// 写真の登録画面
window.RegisterScreen = (() => {
  const { SLOTS, MAX_PER_SLOT } = PhotoStore;
  const STAGE_R = [18, 25, 34, 45, 58, 74];
  const STAGE_COLOR = ['#ff4d8d', '#ff8a00', '#22b35e', '#1e90ff', '#8b4dff', '#d4a000'];
  const listEl = document.getElementById('register-list');
  let urls = [];
  let busy = false;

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

      const strip = el('div', 'strip');
      for (const p of photos) {
        const url = URL.createObjectURL(p.blob);
        urls.push(url);
        const th = el('div', 'thumb');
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
      listEl.appendChild(row);
    });
  }

  async function addPhotos(slot, files) {
    if (!files.length || busy) return;
    busy = true;
    listEl.querySelectorAll('.add').forEach(a => a.classList.add('loading')); // 処理中は他の段階も押せなくする
    try {
      const { added, overLimit, failed } = await PhotoStore.add(slot.id, files);
      const notes = [];
      if (overLimit) notes.push(`${MAX_PER_SLOT}枚をこえた${overLimit}枚は追加しませんでした`);
      if (failed) notes.push(`${failed}枚は読み込めませんでした（JPEG・PNGなどの写真を選んでください）`);
      if (notes.length) Toast.show(`${slot.label}: ${added}枚追加。` + notes.join('。'));
    } catch (err) {
      Toast.show('写真を保存できませんでした: ' + err.message);
    } finally {
      busy = false;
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
  function show(text, buttonLabel, onClick) {
    msg.textContent = text;
    btn.hidden = !buttonLabel;
    btn.textContent = buttonLabel || '';
    action = onClick || null;
    box.classList.add('show');
    clearTimeout(timer);
    timer = setTimeout(hide, buttonLabel ? 6000 : 4000);
  }
  return { show, hide };
})();
