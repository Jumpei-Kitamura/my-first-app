// その場で撮る画面: 段階1 → … → 段階6 → ラスボス の順に1枚ずつ撮る（とばしてもよい）
// 撮った写真は最後に SnapStore にまとめて保存する（前に撮った顔はそこで入れかわる）。途中でやめたら前の顔のまま
window.ShootScreen = (() => {
  const STEPS = [
    { slot: 'stage1', label: '段階1', hint: 'いちばん小さいブロック' },
    { slot: 'stage2', label: '段階2', hint: '段階1が2つくっつくと、これになる' },
    { slot: 'stage3', label: '段階3', hint: '段階2が2つくっつくと、これになる' },
    { slot: 'stage4', label: '段階4', hint: '段階3が2つくっつくと、これになる' },
    { slot: 'stage5', label: '段階5', hint: '段階4が2つくっつくと、これになる' },
    { slot: 'stage6', label: '段階6', hint: 'いちばん大きいブロック' },
    { slot: 'boss', label: 'ラスボス', hint: '段階6どうしが合体すると出てくるボス' },
  ];
  const STAGE_COLOR = ['#ff4d8d', '#ff8a00', '#22b35e', '#1e90ff', '#8b4dff', '#d4a000'];
  const KINDS = [{ id: 'face', label: '👤 人（顔）' }, { id: 'whole', label: '🐾 動物（全体）' }];

  const $ = id => document.getElementById(id);
  const ui = {
    step: $('shoot-step'), dot: $('shoot-dot'), label: $('shoot-label'), hint: $('shoot-hint'),
    kind: $('shoot-kind'), preview: $('shoot-preview'), img: $('shoot-img'), msg: $('shoot-msg'),
    camera: $('shoot-camera'), album: $('shoot-album'), cameraFile: $('shoot-camera-file'), albumFile: $('shoot-album-file'),
    next: $('shoot-next'), skip: $('shoot-skip'), dots: $('shoot-dots'), back: $('shoot-back'),
  };

  let step = 0;
  let draft = {};   // slot -> { kind, blob, cut, hull, file, url }（撮ったもの）。null はとばした段階
  let kinds = {};   // slot -> 'face' | 'whole'（毎回「人」から始まる）
  let busy = false;
  let job = 0;      // 切り抜き中に段階を移ったら、古い結果は捨てる
  let handlers = null;

  const cur = () => STEPS[step];
  const kindOf = slot => (slot === 'boss' ? 'face' : kinds[slot] || 'face');

  function freeAll() {
    for (const d of Object.values(draft)) if (d && d.url) URL.revokeObjectURL(d.url);
    draft = {};
  }

  function setBusy(b) {
    busy = b;
    [ui.camera, ui.album, ui.next, ui.skip].forEach(x => { x.disabled = b; });
    ui.kind.querySelectorAll('button').forEach(x => { x.disabled = b; });
  }

  function render() {
    const s = cur();
    const isBoss = s.slot === 'boss';
    const d = draft[s.slot];
    ui.step.textContent = `${step + 1} / ${STEPS.length}`;
    ui.label.textContent = s.label;
    ui.hint.textContent = s.hint;
    if (isBoss) {
      ui.dot.textContent = '👑';
      Object.assign(ui.dot.style, { width: '34px', height: '34px', background: 'none' });
    } else {
      const size = 14 + step * 4;
      ui.dot.textContent = '';
      Object.assign(ui.dot.style, { width: size + 'px', height: size + 'px', background: STAGE_COLOR[step] });
    }

    // 人／動物（ラスボスは顔だけ）
    ui.kind.hidden = isBoss;
    ui.kind.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', b.dataset.kind === kindOf(s.slot)));

    // 見本
    const has = !!(d && d.url);
    ui.img.hidden = !has;
    if (has) ui.img.src = d.url;
    ui.preview.classList.toggle('boss', isBoss);
    if (!busy) {
      ui.msg.textContent = has ? 'こんなふうにブロックになるよ'
        : isBoss ? 'ボスにしたい人の顔を、正面から大きく撮ってね'
        : kindOf(s.slot) === 'whole' ? '動物の全身が入るように撮ってね' : '顔を正面から大きく撮ってね';
      ui.msg.classList.remove('error');
    }

    ui.camera.textContent = has ? '📷 撮り直す' : '📷 撮る';
    ui.camera.className = has ? 'secondary' : 'primary';
    ui.next.hidden = !has;
    ui.next.textContent = step === STEPS.length - 1 ? 'これでOK・完成！' : 'これでOK →';
    ui.skip.textContent = step === STEPS.length - 1 ? 'とばして完成' : 'とばす（色の丸にする）';

    // 下の進みぐあい
    ui.dots.innerHTML = '';
    STEPS.forEach((st, i) => {
      const dd = draft[st.slot];
      const e = document.createElement('span');
      e.className = 'sdot' + (i === step ? ' now' : '') + (dd === null ? ' skipped' : '');
      e.style.borderColor = i < 6 ? STAGE_COLOR[i] : '#3b2a1a';
      if (dd && dd.url) {
        const im = document.createElement('img');
        im.src = dd.url;
        im.alt = '';
        e.appendChild(im);
      } else {
        e.textContent = i < 6 ? String(i + 1) : '👑';
      }
      ui.dots.appendChild(e);
    });
  }

  // 写真を切り抜いて見本を出す（保存はまだしない）
  async function useFile(file) {
    if (!file) return;
    const s = cur();
    const kind = kindOf(s.slot);
    const my = ++job;
    setBusy(true);
    ui.msg.classList.remove('error');
    ui.msg.textContent = (kind === 'whole' ? '動物' : '顔') + 'を切り抜いています…（はじめてのときは少し時間がかかります）';
    try {
      const row = await SnapStore.prepare(file, kind);
      if (my !== job) return;
      const old = draft[s.slot];
      if (old && old.url) URL.revokeObjectURL(old.url);
      draft[s.slot] = { ...row, file, url: URL.createObjectURL(row.cut) };
      setBusy(false);
      render();
    } catch (err) {
      if (my !== job) return;
      setBusy(false);
      render();
      ui.msg.classList.add('error');
      if (err instanceof Cutout.CutoutError) {
        ui.msg.textContent = kind === 'whole'
          ? '動物が見つかりませんでした。全身がはっきりうつるように撮り直してね（犬・猫・鳥・馬・牛・羊）'
          : '顔が見つかりませんでした。顔が正面に大きくうつるように撮り直してね';
      } else {
        ui.msg.textContent = '切り抜けませんでした（AIを読み込めませんでした）。電波のよいところでもう一度ためしてね';
      }
    }
  }

  function go(i) {
    job++;
    setBusy(false);
    step = i;
    Cutout.warmUp(kindOf(cur().slot));
    render();
  }

  async function finish() {
    const rows = STEPS.map(s => draft[s.slot]).map((d, i) => d && d.url
      ? { slot: STEPS[i].slot, kind: d.kind, blob: d.blob, cut: d.cut, hull: d.hull } : null).filter(Boolean);
    setBusy(true);
    ui.msg.classList.remove('error');
    ui.msg.textContent = 'ほぞんしています…';
    try {
      await SnapStore.replaceAll(rows);
      SnapStore.persist();
      const h = handlers;
      stop();
      h.onDone(rows.length);
    } catch (err) {
      setBusy(false);
      ui.msg.classList.add('error');
      ui.msg.textContent = 'ほぞんできませんでした: ' + err.message;
    }
  }

  function next() {
    if (busy) return;
    if (step === STEPS.length - 1) finish();
    else go(step + 1);
  }

  // ---- ボタン ----
  ui.camera.addEventListener('click', () => { ui.cameraFile.value = ''; ui.cameraFile.click(); });
  ui.album.addEventListener('click', () => { ui.albumFile.value = ''; ui.albumFile.click(); });
  ui.cameraFile.addEventListener('change', () => useFile(ui.cameraFile.files[0]));
  ui.albumFile.addEventListener('change', () => useFile(ui.albumFile.files[0]));
  ui.next.addEventListener('click', next);
  ui.skip.addEventListener('click', () => {
    if (busy) return;
    const s = cur();
    const old = draft[s.slot];
    if (old && old.url) URL.revokeObjectURL(old.url);
    draft[s.slot] = null;
    next();
  });
  for (const k of KINDS) {
    const b = document.createElement('button');
    b.dataset.kind = k.id;
    b.textContent = k.label;
    b.addEventListener('click', () => {
      if (busy) return;
      const s = cur();
      if (kindOf(s.slot) === k.id) return;
      kinds[s.slot] = k.id;
      Cutout.warmUp(k.id);
      const d = draft[s.slot];
      if (d && d.file) useFile(d.file); // 撮った写真を、選び直した切り抜き方でもう一度
      else render();
    });
    ui.kind.appendChild(b);
  }
  // ← は1つ前の段階へ。最初の段階なら撮るのをやめる
  ui.back.addEventListener('click', () => {
    if (step > 0) { go(step - 1); return; }
    const taken = Object.values(draft).some(d => d && d.url);
    if (taken && !confirm('撮るのをやめますか？（いま撮った顔は消えて、前の顔のままになります）')) return;
    const h = handlers;
    stop();
    h.onCancel();
  });

  function start(h) {
    handlers = h;
    freeAll();
    kinds = {};
    go(0);
  }

  function stop() {
    job++;
    setBusy(false);
    freeAll();
    ui.img.removeAttribute('src');
    handlers = null;
  }

  return { start, stop };
})();
