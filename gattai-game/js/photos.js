// 写真の保存（端末内の IndexedDB のみ。サーバーには送らない）
// slot: 'stage1' 〜 'stage6' と 'boss'
window.PhotoStore = (() => {
  const DB_NAME = 'gattai-game';
  const STORE = 'photos';
  const MAX_PER_SLOT = 10;
  const MAX_SIDE = 800; // 保存前に長辺をこのサイズまで縮める

  const SLOTS = [
    { id: 'stage1', label: '段階1', hint: 'いちばん小さい・上から落ちてくる' },
    { id: 'stage2', label: '段階2', hint: '上から落ちてくる' },
    { id: 'stage3', label: '段階3', hint: '上から落ちてくる' },
    { id: 'stage4', label: '段階4', hint: '合体でだけ出てくる' },
    { id: 'stage5', label: '段階5', hint: '合体でだけ出てくる' },
    { id: 'stage6', label: '段階6', hint: 'いちばん大きい・2つ合体でラスボス登場' },
    { id: 'boss', label: 'ラスボス', hint: '段階6どうしが合体すると登場する顔' },
  ];

  // ---- 接続（切れたら次の操作でつなぎ直す） ----
  let dbPromise = null;
  function db() {
    if (!dbPromise) {
      dbPromise = new Promise((resolve, reject) => {
        const req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = () => {
          const store = req.result.createObjectStore(STORE, { keyPath: 'id', autoIncrement: true });
          store.createIndex('slot', 'slot');
        };
        req.onsuccess = () => {
          const d = req.result;
          d.onclose = () => { dbPromise = null; };
          d.onversionchange = () => { d.close(); dbPromise = null; };
          resolve(d);
        };
        req.onerror = () => reject(req.error);
        req.onblocked = () => reject(new Error('別のタブがデータベースを使用中です'));
      }).catch(err => { dbPromise = null; throw err; });
    }
    return dbPromise;
  }

  function runTx(d, mode, fn) {
    return new Promise((resolve, reject) => {
      const t = d.transaction(STORE, mode);
      let result;
      try { fn(t.objectStore(STORE), v => { result = v; }); } catch (err) { reject(err); }
      t.oncomplete = () => resolve(result);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error || new Error('保存が中断されました'));
    });
  }

  // iOS ではバックグラウンド復帰後に接続が切れることがあるので、1回だけつなぎ直して再試行する
  async function tx(mode, fn) {
    try {
      return await runTx(await db(), mode, fn);
    } catch (err) {
      dbPromise = null;
      return runTx(await db(), mode, fn);
    }
  }

  // 全写真を { slotId: [{id, slot, blob, cut?, hull?, kind?}] } の形で返す（cut がない古い写真は丸く切って使う）
  async function all() {
    const rows = await tx('readonly', (s, done) => { s.getAll().onsuccess = e => done(e.target.result); });
    const bySlot = Object.fromEntries(SLOTS.map(s => [s.id, []]));
    for (const r of rows) if (bySlot[r.slot]) bySlot[r.slot].push(r);
    return bySlot;
  }

  // ---- 画像の縮小 ----
  async function decode(file) {
    if (window.createImageBitmap) {
      try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch (_) { /* 下で代替 */ }
    }
    // 古い Safari 向け: <img> で読む（iOS 13.4 以降は EXIF の向きを自動反映）
    const url = URL.createObjectURL(file);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      return img;
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  async function shrink(file) {
    const src = await decode(file);
    const sw = src.width || src.naturalWidth, sh = src.height || src.naturalHeight;
    const k = Math.min(1, MAX_SIDE / Math.max(sw, sh));
    const c = document.createElement('canvas');
    c.width = Math.round(sw * k); c.height = Math.round(sh * k);
    c.getContext('2d').drawImage(src, 0, 0, c.width, c.height);
    if (src.close) src.close();
    try {
      return await new Promise((resolve, reject) =>
        c.toBlob(b => (b ? resolve(b) : reject(new Error('画像の変換に失敗しました'))), 'image/jpeg', 0.85));
    } finally {
      c.width = c.height = 0; // iOS の canvas メモリを早めに解放
    }
  }

  // 追加。先に全部縮小・切り抜きしてから、枚数の確認と保存を1つのトランザクションで行う
  // kind: 'face'（人・顔だけ）/ 'whole'（動物・全体）
  // 戻り値: { added, overLimit, failed, notFound }
  async function add(slot, files, kind, onProgress) {
    // 入りきらない分は、時間のかかる切り抜きの前に外しておく（最終確認は保存時にもう一度する）
    const have = await tx('readonly', (s, done) => { s.index('slot').count(slot).onsuccess = e => done(e.target.result); });
    const skipped = Math.max(0, files.length - Math.max(0, MAX_PER_SLOT - have));
    files = files.slice(0, files.length - skipped);
    const rows = [];
    let failed = 0, notFound = 0;
    for (const [i, f] of files.entries()) {
      if (onProgress) onProgress(i, files.length);
      let blob;
      try { blob = await shrink(f); } catch (_) { failed++; continue; }
      try {
        const { cut, hull } = await Cutout.process(blob, kind);
        rows.push({ slot, kind, blob, cut, hull, createdAt: Date.now() });
      } catch (err) {
        if (err instanceof Cutout.CutoutError) notFound++;
        else throw err; // AIの読み込み失敗などは呼び出し側で知らせる
      }
    }
    let added = 0;
    if (rows.length) {
      // 古い Safari でもトランザクションが閉じないよう、Promise ではなくコールバックの中で追加する
      added = await tx('readwrite', (s, done) => {
        s.index('slot').count(slot).onsuccess = (e) => {
          const room = Math.max(0, MAX_PER_SLOT - e.target.result);
          const list = rows.slice(0, room);
          for (const row of list) s.add(row);
          done(list.length);
        };
      });
    }
    return { added, overLimit: rows.length - added + skipped, failed, notFound };
  }

  const remove = id => tx('readwrite', s => { s.delete(id); });
  const restore = record => tx('readwrite', s => { s.put(record); }); // 「元に戻す」用
  const clearAll = () => tx('readwrite', s => { s.clear(); });

  // ブラウザに「勝手に消さないで」と頼む（許可されるかはブラウザ次第）
  async function persist() {
    try {
      if (navigator.storage && navigator.storage.persist) return await navigator.storage.persist();
    } catch (_) { /* 非対応 */ }
    return false;
  }

  return { SLOTS, MAX_PER_SLOT, all, add, remove, restore, clearAll, persist };
})();
