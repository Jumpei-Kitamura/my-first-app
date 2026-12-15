import {
  DECADES, decadeOf, targetAge, IMAGE_MODELS, TEXT_MODELS, QUESTIONS,
  buildImagePrompt, imageBody, extractImage, callGemini,
  buildLifePrompt, lifeBody, parseLife, runPool, ApiError,
} from './core.js';

const $ = (id) => document.getElementById(id);
const K_KEY = 'timemirror.key';
const K_MODEL = 'timemirror.imgModel';

// localStorage が使えない環境でも動くように
const ls = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* 無視 */ } },
  del(k) { try { localStorage.removeItem(k); } catch { /* 無視 */ } },
};
// 使えたモデルとAPIの版を覚えておく（キーとは別、写真は入れない）
const comboStore = {
  get(k) { try { return JSON.parse(ls.get(k) || 'null'); } catch { return null; } },
  set(k, v) { ls.set(k, JSON.stringify(v)); },
};

const state = {
  key: ls.get(K_KEY) || '',
  photo: null,      // { dataUrl, base64 }
  age: null,
  answers: {},
  life: null,       // parseLife の結果
  images: {},       // decade -> dataUrl
  status: {},       // decade -> 'wait' | 'ok' | 'fail' | 'now'
  run: 0,           // やり直したとき古い結果を捨てる印
};

// ---------- 画面の切り替え ----------
function show(id) {
  document.querySelectorAll('.screen').forEach(s => s.classList.toggle('on', s.id === id));
  window.scrollTo({ top: 0 });
}
document.querySelectorAll('[data-back]').forEach(b => b.addEventListener('click', () => show(b.dataset.back)));

// ホームの帯（10代〜90代を色の濃さで）
$('s-home').querySelector('.strip').innerHTML = DECADES.map((d, i) =>
  `<span style="background:hsl(${8 + i * 2} ${90 - i * 7}% ${66 - i * 5}%)">${d}代</span>`).join('');

$('go').addEventListener('click', () => show(state.key ? 's-photo' : 's-key'));
$('openKey').addEventListener('click', () => { $('key').value = state.key; show('s-key'); });

// ---------- APIキー ----------
$('imgModel').innerHTML = ['自動（おすすめ）', ...IMAGE_MODELS].map((m, i) =>
  `<option value="${i ? m : ''}">${m}</option>`).join('');
$('imgModel').value = ls.get(K_MODEL) || '';

$('saveKey').addEventListener('click', () => {
  const k = $('key').value.trim();
  if (!k) { $('key').focus(); return; }
  state.key = k;
  if ($('remember').checked) ls.set(K_KEY, k); else ls.del(K_KEY);
  const m = $('imgModel').value;
  if (m) ls.set(K_MODEL, m); else ls.del(K_MODEL);
  ls.del('timemirror.combo.img');
  show('s-photo');
});
$('forgetKey').addEventListener('click', () => {
  state.key = ''; $('key').value = ''; ls.del(K_KEY);
  $('forgetKey').textContent = '消しました';
  setTimeout(() => { $('forgetKey').textContent = 'キーを消す'; }, 1500);
});

// ---------- 写真と年齢 ----------
$('file').addEventListener('change', async (e) => {
  const f = e.target.files?.[0];
  if (!f) return;
  try {
    state.photo = await squarePhoto(f, 768);
    const pick = $('pick');
    pick.querySelector('.hint')?.remove();
    pick.querySelector('img')?.remove();
    const img = new Image();
    img.src = state.photo.dataUrl; img.alt = '選んだ写真';
    pick.prepend(img);
    $('again').hidden = false;
  } catch {
    alertBox('この写真は読み込めませんでした。別の写真を選んでください。');
  }
  updateReady();
});
$('again').addEventListener('click', () => $('file').click());
$('age').addEventListener('input', updateReady);

function readAge() {
  const n = Math.round(Number($('age').value));
  return n >= 1 && n <= 110 ? n : null;
}
function updateReady() {
  const ok = !!state.photo && !!readAge();
  $('toQuiz').disabled = !ok; $('skipQuiz').disabled = !ok;
}

// 真ん中を正方形に切り取り、少し上寄せ（顔は上の方にあることが多い）
async function squarePhoto(file, size) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((ok, ng) => { const i = new Image(); i.onload = () => ok(i); i.onerror = ng; i.src = url; });
    const s = Math.min(img.naturalWidth, img.naturalHeight);
    const sx = (img.naturalWidth - s) / 2;
    const sy = img.naturalHeight > img.naturalWidth ? (img.naturalHeight - s) * 0.3 : 0;
    const c = document.createElement('canvas');
    c.width = c.height = Math.min(size, s);
    c.getContext('2d').drawImage(img, sx, sy, s, s, 0, 0, c.width, c.height);
    const dataUrl = c.toDataURL('image/jpeg', 0.9);
    return { dataUrl, base64: dataUrl.split(',')[1] };
  } finally {
    URL.revokeObjectURL(url);
  }
}

$('skipQuiz').addEventListener('click', () => { state.answers = {}; start(); });
$('toQuiz').addEventListener('click', () => { renderQuiz(); show('s-quiz'); });

// ---------- 質問 ----------
function renderQuiz() {
  $('qs').innerHTML = QUESTIONS.map(q => `
    <div class="q">
      <h3 id="h-${q.id}">${q.q}</h3>
      ${q.free
        ? `<input type="text" id="a-${q.id}" maxlength="40" placeholder="${q.placeholder}" aria-labelledby="h-${q.id}">`
        : `<div class="opts" role="group" aria-labelledby="h-${q.id}">${q.opts.map(o =>
            `<button type="button" class="opt" data-q="${q.id}" aria-pressed="${state.answers[q.id] === o}">${o}</button>`).join('')}</div>`}
    </div>`).join('');
  const free = QUESTIONS.find(q => q.free);
  if (free) $('a-' + free.id).value = state.answers[free.id] || '';
}
$('qs').addEventListener('click', (e) => {
  const b = e.target.closest('.opt');
  if (!b) return;
  const id = b.dataset.q;
  const same = state.answers[id] === b.textContent;
  state.answers[id] = same ? '' : b.textContent;
  b.parentElement.querySelectorAll('.opt').forEach(o => o.setAttribute('aria-pressed', String(o === b && !same)));
});
$('quizDone').addEventListener('click', () => {
  const free = QUESTIONS.find(q => q.free);
  if (free) state.answers[free.id] = $('a-' + free.id).value.trim();
  start();
});

// ---------- つくる ----------
function hasAnswers() { return Object.values(state.answers).some(Boolean); }

async function start() {
  state.age = readAge();
  if (!state.photo || !state.age) { show('s-photo'); return; }
  if (!state.key) { show('s-key'); return; }
  const run = ++state.run;
  state.life = null; state.images = {}; state.status = {};
  const nowD = decadeOf(state.age);
  for (const d of DECADES) state.status[d] = d === nowD ? 'now' : 'wait';
  state.images[nowD] = state.photo.dataUrl;
  $('title').textContent = 'あなたの時間旅行';
  $('save').disabled = true;
  show('s-result');
  renderGrid(); renderLife();

  if (hasAnswers()) {
    setStatus('各年代の暮らしを考えています…');
    try {
      const { json } = await callGemini({
        key: state.key, models: TEXT_MODELS, body: lifeBody(buildLifePrompt({ age: state.age, answers: state.answers })),
        store: comboStore, storeKey: 'timemirror.combo.text',
      });
      if (run !== state.run) return;
      state.life = parseLife(json);
      if (state.life.title) $('title').textContent = state.life.title;
      renderLife();
    } catch (e) {
      if (run !== state.run) return;
      if (e instanceof ApiError && (e.kind === 'key' || e.kind === 'billing')) { fatal(e); return; }
      setStatus('暮らしの予想はうまくいかなかったので、顔だけ描きます。');
    }
  }
  await paintAll(run);
}

async function paintAll(run, only) {
  const todo = only || DECADES.filter(d => state.status[d] === 'wait');
  todo.forEach(d => { state.status[d] = 'wait'; renderTile(d); });
  state.lastErr = '';
  progress();
  let stop = null;
  await runPool(todo, 3, async (d) => {
    if (stop || run !== state.run) return;
    try {
      await paintOne(d, run);
    } catch (e) {
      if (run !== state.run) return;
      state.status[d] = 'fail';
      if (e instanceof ApiError && (e.kind === 'key' || e.kind === 'billing' || e.kind === 'model')) stop = e;
      else state.lastErr = e.message;
    }
    renderTile(d); renderLife(); progress();
  });
  if (run !== state.run) return;
  if (stop) { fatal(stop); return; }
  if (!DECADES.some(d => state.status[d] === 'wait')) progress(true);
}

async function paintOne(d, run) {
  const scene = state.life?.byDecade?.[d]?.scene || '';
  const prompt = buildImagePrompt({ decade: d, age: state.age, scene });
  const fixed = ls.get(K_MODEL);
  const models = fixed ? [fixed, ...IMAGE_MODELS.filter(m => m !== fixed)] : IMAGE_MODELS;
  // 1度だけ、止められたら言い回しをやわらげてもう1回
  for (let attempt = 0; attempt < 2; attempt++) {
    const p = attempt ? prompt.replace(/Background and outfit:.*\n?/, '') + '\nKeep it a simple, friendly portrait.' : prompt;
    const { json } = await callGemini({
      key: state.key, models, body: imageBody({ prompt: p, photoBase64: state.photo.base64 }),
      store: comboStore, storeKey: 'timemirror.combo.img',
    });
    if (run !== state.run) return;
    const r = extractImage(json);
    if (!r.blocked) {
      state.images[d] = `data:${r.mime};base64,${r.data}`;
      state.status[d] = 'ok';
      return;
    }
  }
  throw new ApiError('blocked', 'この年代はAIが描きませんでした');
}

function setStatus(t) { $('status').textContent = t; }
function progress(done) {
  const n = DECADES.filter(d => state.status[d] === 'ok' || state.status[d] === 'now').length;
  const failed = DECADES.filter(d => state.status[d] === 'fail').length;
  $('prog').style.width = `${Math.round(n / 9 * 100)}%`;
  const waiting = DECADES.some(d => state.status[d] === 'wait');
  if (done || !waiting) {
    $('save').disabled = n < 2;
    setStatus(failed
      ? `${n}枚できました。描けなかった年代は「もう一度」で描き直せます。${state.lastErr ? '（' + state.lastErr + '）' : ''}`
      : '9枚そろいました。写真をタップすると大きく見られます。');
  } else {
    setStatus(`描いています… ${n} / 9（1枚10〜30秒ほど）`);
  }
}
function fatal(e) {
  setStatus('');
  const box = document.createElement('div');
  box.className = 'warn';
  box.textContent = e.message;
  const b = document.createElement('button');
  b.className = 'link'; b.textContent = 'APIキーの設定を開く';
  b.addEventListener('click', () => { $('key').value = state.key; show('s-key'); });
  box.append(document.createElement('br'), b);
  $('status').replaceChildren(box);
  DECADES.forEach(d => { if (state.status[d] === 'wait') state.status[d] = 'fail'; });
  renderGrid();
}
function alertBox(msg) {
  const w = document.createElement('div');
  w.className = 'warn'; w.textContent = msg;
  $('pick').after(w);
  setTimeout(() => w.remove(), 5000);
}

// ---------- 表示 ----------
function renderGrid() {
  $('grid').innerHTML = DECADES.map(d => `<div id="t-${d}"></div>`).join('');
  DECADES.forEach(renderTile);
}
function renderTile(d) {
  const st = state.status[d];
  const el = document.createElement('button');
  el.type = 'button';
  el.className = 'tile' + (st === 'wait' ? ' wait' : '');
  el.setAttribute('aria-label', `${d}代`);
  if (state.images[d]) {
    const img = new Image(); img.src = state.images[d]; img.alt = `${d}代の顔`;
    el.append(img);
  } else if (st === 'fail') {
    const m = document.createElement('span'); m.className = 'msg'; m.textContent = '描けませんでした';
    const r = document.createElement('span'); r.className = 'btn retry'; r.textContent = 'もう一度'; r.dataset.retry = d;
    el.append(m, r);
  }
  const lab = document.createElement('span'); lab.className = 'lab'; lab.textContent = `${d}代`;
  el.append(lab);
  if (st === 'now') { const n = document.createElement('span'); n.className = 'now'; n.textContent = 'いま'; el.append(n); }
  $('t-' + d).replaceWith(el); el.id = 't-' + d;
}
$('grid').addEventListener('click', (e) => {
  const r = e.target.closest('[data-retry]');
  if (r) { paintAll(state.run, [Number(r.dataset.retry)]); return; }
  const t = e.target.closest('.tile');
  if (t) openBig(Number(t.id.slice(2)));
});

function renderLife() {
  const ul = $('life');
  if (!state.life) { ul.hidden = true; ul.innerHTML = ''; return; }
  ul.hidden = false;
  ul.replaceChildren(...DECADES.map(d => {
    const L = state.life.byDecade[d];
    const li = document.createElement('li');
    li.dataset.d = d;
    const pic = state.images[d] ? Object.assign(new Image(), { src: state.images[d], alt: '' }) : Object.assign(document.createElement('span'), { className: 'ph' });
    const box = document.createElement('div');
    const h = document.createElement('b'); h.textContent = `${d}代${L?.place ? '｜' + L.place : ''}`;
    const p = document.createElement('span'); p.textContent = L?.life || '';
    const w = document.createElement('div'); w.className = 'w'; w.textContent = L?.word ? `「${L.word}」` : '';
    box.append(h, p, w);
    li.append(pic, box);
    return li;
  }));
}
$('life').addEventListener('click', (e) => {
  const li = e.target.closest('li');
  if (li) openBig(Number(li.dataset.d));
});

// ---------- 大きく見る（スライダーで年代を行き来） ----------
let bigFront = 'bigA';
function openBig(d) {
  const i = DECADES.indexOf(d);
  $('slider').value = i;
  setBig(i, true);
  if (!$('dlg').open) $('dlg').showModal();
}
function setBig(i, instant) {
  const d = DECADES[i];
  const src = state.images[d];
  const back = bigFront === 'bigA' ? 'bigB' : 'bigA';
  if (src) {
    $(back).src = src;
    $(back).style.transition = instant ? 'none' : '';
    $(bigFront).style.transition = instant ? 'none' : '';
    $(back).style.opacity = 1; $(bigFront).style.opacity = 0;
    bigFront = back;
  }
  $('bigLab').textContent = `${d}代` + (state.status[d] === 'now' ? '（いま）' : '');
  const L = state.life?.byDecade?.[d];
  $('bigText').textContent = L ? `${L.place ? L.place + '。' : ''}${L.life}${L.word ? '「' + L.word + '」' : ''}`
    : (src ? `${targetAge(d)}歳ごろのあなた（AIの想像）` : 'この年代はまだ描けていません。');
}
$('slider').addEventListener('input', (e) => setBig(Number(e.target.value)));
$('close').addEventListener('click', () => $('dlg').close());
$('dlg').addEventListener('click', (e) => { if (e.target === $('dlg')) $('dlg').close(); });
$('dlg').addEventListener('keydown', (e) => {
  const s = $('slider');
  if (e.target === s) return;
  if (e.key === 'ArrowRight' && s.value < 8) { s.value = Number(s.value) + 1; setBig(Number(s.value)); }
  if (e.key === 'ArrowLeft' && s.value > 0) { s.value = Number(s.value) - 1; setBig(Number(s.value)); }
});

// ---------- まとめ画像 ----------
$('save').addEventListener('click', async () => {
  $('save').disabled = true;
  try {
    const blob = await collage();
    const file = new File([blob], 'timemirror.jpg', { type: 'image/jpeg' });
    if (navigator.canShare?.({ files: [file] })) {
      try { await navigator.share({ files: [file], title: 'タイムミラー' }); return; } catch (e) { if (e?.name === 'AbortError') return; }
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = 'timemirror.jpg';
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  } finally {
    $('save').disabled = false;
  }
});

async function collage() {
  const W = 1080, M = 40, G = 16, C = (W - M * 2 - G * 2) / 3;
  const top = 150, H = top + C * 3 + G * 2 + 110;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d');
  g.fillStyle = '#1f2430'; g.fillRect(0, 0, W, H);
  g.fillStyle = '#ffffff';
  g.font = '900 56px "Zen Maru Gothic", sans-serif';
  g.fillText(state.life?.title || 'タイムミラー', M, 92, W - M * 2);
  g.fillStyle = '#c9ccd6'; g.font = '500 28px "Zen Maru Gothic", sans-serif';
  g.fillText('10代から90代まで', M, 132);
  for (let i = 0; i < 9; i++) {
    const d = DECADES[i];
    const x = M + (i % 3) * (C + G), y = top + Math.floor(i / 3) * (C + G);
    g.save(); roundRect(g, x, y, C, C, 22); g.clip();
    g.fillStyle = '#3a4050'; g.fillRect(x, y, C, C);
    if (state.images[d]) {
      const img = await loadImg(state.images[d]);
      g.drawImage(img, x, y, C, C);
    }
    g.restore();
    const label = `${d}代`;
    g.font = '700 30px "Zen Maru Gothic", sans-serif';
    const tw = g.measureText(label).width + 28;
    g.fillStyle = state.status[d] === 'now' ? '#ff5a4e' : 'rgba(31,36,48,.85)';
    roundRect(g, x + 12, y + C - 56, tw, 44, 22); g.fill();
    g.fillStyle = '#fff'; g.fillText(label, x + 26, y + C - 23);
  }
  g.fillStyle = '#c9ccd6'; g.font = '500 26px "Zen Maru Gothic", sans-serif';
  g.fillText('タイムミラー｜顔はAIが描いた想像です', M, H - 46);
  return new Promise(ok => c.toBlob(ok, 'image/jpeg', 0.9));
}
function roundRect(g, x, y, w, h, r) {
  g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
}
function loadImg(src) {
  return new Promise((ok, ng) => { const i = new Image(); i.onload = () => ok(i); i.onerror = ng; i.src = src; });
}

$('restart').addEventListener('click', () => {
  state.run++;
  state.photo = null; state.answers = {}; state.life = null; state.images = {};
  $('file').value = ''; $('age').value = '';
  const pick = $('pick');
  pick.querySelector('img')?.remove();
  if (!pick.querySelector('.hint')) {
    const h = document.createElement('span'); h.className = 'hint'; h.innerHTML = 'タップして<br>写真を撮る・選ぶ'; pick.prepend(h);
  }
  $('again').hidden = true; updateReady();
  show('s-home');
});
