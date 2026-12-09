// 写真の登録画面
window.RegisterScreen = (() => {
  const { SLOTS, MAX_PER_SLOT } = PhotoStore;
  const STAGE_R = [20, 28, 39, 56, 80, 112];
  const STAGE_COLOR = ['#ff4d8d', '#ff8a00', '#22b35e', '#1e90ff', '#8b4dff', '#d4a000'];
  const listEl = document.getElementById('register-list');
  let urls = [];
  let busy = false;
  let progress = null; // { slot, text } 切り抜き中の表示

  // 段階ごとに「人（顔だけ）」「動物（全体）」を選ぶ。ラスボスは顔だけ
  const KINDS = [{ id: 'face', label: '👤 人（顔）' }, { id: 'whole', label: '🐾 動物（全体）' }];
  const kindOf = slotId => (slotId === 'boss' ? 'face' : localStorage.getItem('gattai-kind-' + slotId) || 'face');

  function freeUrls() {
    urls.forEach(u => URL.revokeObjectURL(u));
    urls = [];
  }

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  async function render() {
    const bySlot = await PhotoStore.all();
    freeUrls();
    listEl.innerHTML = '';
    SLOTS.forEach((slot, i) => {
      const photos = bySlot[slot.id];
      const isBoss = slot.id === 'boss';
      const row = el('section', 'slot' + (isBoss ? ' boss' : ''));
      row.dataset.slot = slot.id;

      // 見出し: 大きさの見本・名前・説明・枚数
      const head = el('div', 'slot-head');
      const size = el('span', 'size-dot');
      if (!isBoss) {
        const d = Math.round(STAGE_R[i] * 0.42) + 6;
        Object.assign(size.style, { width: d + 'px', height: d + 'px', background: STAGE_COLOR[i] });
      } else {
        size.textContent = '👑';
      }
      const title = el('div', 'slot-title');
      title.append(el('b', null, slot.label), el('small', null, slot.hint));
      head.append(size, title, el('span', 'count', `${photos.length} / ${MAX_PER_SLOT}`));
      row.appendChild(head);

      if (!isBoss) {
        const seg = el('div', 'kind-seg');
        seg.setAttribute('role', 'group');
        seg.setAttribute('aria-label', `${slot.label}の切り抜き方`);
        for (const k of KINDS) {
          const b = el('button', null, k.label);
          b.setAttribute('aria-pressed', kindOf(slot.id) === k.id);
          b.addEventListener('click', () => {
            localStorage.setItem('gattai-kind-' + slot.id, k.id);
            seg.querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', x === b));
            Cutout.warmUp(k.id);
          });
          seg.appendChild(b);
        }
        row.appendChild(seg);
      }

      const strip = el('div', 'strip');
      for (const p of photos) {
        const url = URL.createObjectURL(p.cut || p.blob);
        urls.push(url);
        const th = el('div', 'thumb' + (p.cut ? ' cut' : ''));
        if (!isBoss) th.style.borderColor = STAGE_COLOR[i];
        const img = el('img');
        img.alt = '';
        img.src = url;
        const del = el('button', 'del', '×');
        del.setAttribute('aria-label', 'この写真を削除');
        del.addEventListener('click', () => removeWithUndo(p, slot.label));
        th.append(img, del);
        strip.appendChild(th);
      }
      if (photos.length < MAX_PER_SLOT) {
        const add = el('label', 'add' + (busy ? ' loading' : ''));
        add.appendChild(el('span', null, '＋'));
        const input = el('input');
        input.type = 'file';
        input.accept = 'image/*';
        input.multiple = true;
        input.hidden = true;
        input.addEventListener('change', (e) => addPhotos(slot, [...e.target.files]));
        add.appendChild(input);
        strip.appendChild(add);
      }
      row.appendChild(strip);
      if (progress && progress.slot === slot.id) row.appendChild(el('p', 'progress', progress.text));
      listEl.appendChild(row);
    });
  }

  async function addPhotos(slot, files) {
    if (!files.length || busy) return;
    busy = true;
    const kind = kindOf(slot.id);
    const setProgress = (text) => {
      progress = { slot: slot.id, text };
      const row = listEl.querySelector(`[data-slot="${slot.id}"]`);
      if (!row) return;
      let p = row.querySelector('.progress');
      if (!p) row.appendChild(p = el('p', 'progress'));
      p.textContent = text;
    };
    listEl.querySelectorAll('.add').forEach(a => a.classList.add('loading')); // 処理中は他の段階も押せなくする
    setProgress('AIを準備しています…（はじめてのときは少し時間がかかります）');
    try {
      const what = kind === 'whole' ? '動物' : '顔';
      const { added, overLimit, failed, notFound } = await PhotoStore.add(slot.id, files, kind, (i, n) =>
        setProgress(`${what}を切り抜いています… ${n > 1 ? `（${i + 1} / ${n}枚目）` : ''}`));
      const notes = [];
      if (notFound) {
        notes.push(kind === 'whole'
          ? `${notFound}枚は動物が見つかりませんでした。動物の全身がはっきり写った写真を選びなおしてください（犬・猫・鳥・馬・牛・羊に対応）`
          : `${notFound}枚は顔が見つかりませんでした。顔が正面に大きく写った写真を選びなおしてください`);
      }
      if (overLimit) notes.push(`${MAX_PER_SLOT}枚をこえた${overLimit}枚は追加しませんでした`);
      if (failed) notes.push(`${failed}枚は読み込めませんでした（JPEG・PNGなどの写真を選んでください）`);
      if (notes.length) Toast.show(`${slot.label}: ${added}枚追加。` + notes.join('。'), null, null, 9000);
      else Toast.show(`${slot.label}に${added}枚追加しました`);
    } catch (err) {
      Toast.show('写真を切り抜けませんでした（AIを読み込めませんでした）: ' + err.message);
    } finally {
      busy = false;
      progress = null;
      render();
    }
  }

  async function removeWithUndo(record, label) {
    await PhotoStore.remove(record.id);
    render();
    Toast.show(`${label}の写真を1枚消しました`, '元に戻す', async () => {
      await PhotoStore.restore(record);
      render();
    });
  }

  // 切り抜き方を変えたあと、登録ずみの写真をまとめて作り直す
  const recutBtn = document.getElementById('recut-all');
  recutBtn.addEventListener('click', async () => {
    if (busy) return;
    if (!confirm('登録した写真を、今の切り抜き方ですべて切り抜き直します。少し時間がかかります。よろしいですか？')) return;
    busy = true;
    recutBtn.disabled = true;
    try {
      const { done, failed, skipped } = await PhotoStore.recutAll((i, n) => { recutBtn.textContent = `切り抜き直し中… ${i + 1}/${n}`; });
      const notes = [];
      if (failed) notes.push(`${failed}枚は切り抜けませんでした（前の切り抜きのまま）`);
      if (skipped) notes.push(`${skipped}枚は元の写真がないのでそのまま`);
      Toast.show(`${done}枚を切り抜き直しました。` + notes.join('。'), null, null, notes.length ? 8000 : 4000);
    } catch (err) {
      Toast.show('切り抜き直せませんでした（AIを読み込めませんでした）: ' + err.message);
    } finally {
      busy = false;
      recutBtn.disabled = false;
      recutBtn.textContent = 'すべて切り抜き直す';
      render();
    }
  });

  document.getElementById('clear-all').addEventListener('click', async () => {
    if (!confirm('登録した写真（段階1〜6とラスボス）をすべて消します。元に戻せません。よろしいですか？')) return;
    await PhotoStore.clearAll();
    render();
  });

  return { show: render, hide: freeUrls };
})();

// 画面下に出る小さなお知らせ（ボタン付きにもできる）
window.Toast = (() => {
  const box = document.getElementById('toast');
  const msg = box.querySelector('.msg');
  const btn = box.querySelector('button');
  let timer = null, action = null;
  btn.addEventListener('click', () => {
    const a = action;
    hide();
    if (a) a();
  });
  function hide() {
    box.classList.remove('show');
    action = null;
    clearTimeout(timer);
  }
  function show(text, buttonLabel, onClick, ms) {
    msg.textContent = text;
    btn.hidden = !buttonLabel;
    btn.textContent = buttonLabel || '';
    action = onClick || null;
    box.classList.add('show');
    clearTimeout(timer);
    timer = setTimeout(hide, ms || (buttonLabel ? 6000 : 4000));
  }
  return { show, hide };
})();
