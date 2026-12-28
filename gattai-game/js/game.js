// パズル本体（落下・物理・合体・ゲームオーバー）
window.Game = (() => {
  const { Engine, Bodies, Composite, Events, Body } = Matter;

  // ---- 定数（論理座標。画面サイズに合わせて拡大縮小して描画する） ----
  const W = 360, H = 600;
  const WALL = 12;
  const DROP_Y = 60;          // ピースを構える高さ
  const LINE_Y = 110;         // これより上に一定時間とどまるとゲームオーバー
  const WARN_Y = LINE_Y + 70; // ここまで積み上がったら警告を出し始める
  const OVER_LIMIT_MS = 2000; // ラインを超えて滞留できる時間（ゲーム内時間）
  const DROP_COOLDOWN_MS = 500;
  // フリック: 離す直前 FLICK_WINDOW_MS の指の速さで飛ばす。FLICK_MIN 未満ならそっと離した扱いで真下に落とす
  const FLICK_WINDOW_MS = 90;
  const FLICK_MIN = 0.5;   // 論理px/ms
  const FLICK_GAIN = 0.55; // 指の速さ → ピースの速さ（px/ステップ）
  const FLICK_MAX = 14;    // 飛ばす速さの上限（壁を突き抜けない程度）

  // 段階1〜6。大きさは1段階ごとに約1.4倍（段階6は段階1の約6倍）。色相を離して、写真のときも縁取りとバッジで見分けられるようにする
  const STAGES = [
    { r: 20, color: '#ff4d8d' }, // ピンク
    { r: 28, color: '#ff8a00' }, // オレンジ
    { r: 39, color: '#22b35e' }, // みどり
    { r: 56, color: '#1e90ff' }, // あお
    { r: 80, color: '#8b4dff' }, // むらさき
    { r: 112, color: '#d4a000' }, // きん
  ];
  const MAX_STAGE = STAGES.length;           // 6
  // お邪魔ブロックは段階6より上にも何回でも合体する。段階7からは1段階ごとに少しずつ大きくして、
  // 壁のあいだに収まる大きさ（OJAMA_R_MAX）で止める。そのあとは大きさはそのままで、合体だけ続く
  const OJAMA_GROW = 1.07;
  const OJAMA_R_MAX = 128; // 切り抜き写真が細長くても（中心から最大1.3倍）幅336の箱に入る大きさ
  const sizeOf = stage => (stage <= MAX_STAGE ? STAGES[stage - 1].r
    : Math.min(OJAMA_R_MAX, STAGES[MAX_STAGE - 1].r * Math.pow(OJAMA_GROW, stage - MAX_STAGE)));
  // 落とすブロックの出やすさ（%）。小さいほど出やすく、段階5・6は落ちてこない（合体でだけできる）
  const SPAWN_WEIGHTS = [45, 32, 18, 5, 0, 0];
  const MORPH_MS = 1000; // 合体の変身にかける時間。どの段階でも同じ1秒（ゲーム内時間）。この間は続けて合体しない
  const MORPH_GROW_MS = 300;       // 合体の最初に、できあがる大きさまで当たり判定を広げて場所を確保する時間
  // ---- 点数 ----
  // 段階nが生まれたときの点（index = 生まれた段階-1）。段階が1つ上がるごとに材料は2倍要るので、
  // 点は2倍より大きく増やす（材料1個あたりの点が、上の段階ほど増える）。大きいブロックは場所をとって
  // 危ないので、その危なさに見合うごほうびにする。前は [0, 1, 3, 6, 10, 15] で、上の段階ほど材料あたりの点が減っていた
  const MERGE_POINTS = [0, 1, 3, 8, 20, 50];
  const FINAL_BONUS = 150;                   // 段階6どうしが消えたときのボーナス（前は50）
  // 連鎖: 合体でできたばかりのブロックが、変身を終えてすぐ（CHAIN_WINDOW_MS 以内）に、もとからあった同じ段階と
  // くっつくと連鎖。2連鎖は合体の点が1.5倍、3連鎖は2倍、4連鎖は2.5倍…。並べ方の工夫に点がつくようにする。
  // （試しに2倍・3倍にしたら、適当に落としても連鎖がよく起き、点の半分が連鎖になって運の差が大きすぎた）
  // 変身が終わったあとに落としたブロックとの合体は連鎖に数えない（ただ速く落とすだけでは取れない）
  const CHAIN_WINDOW_MS = 700;
  const CHAIN_MAX = 5;
  const chainRate = chain => 1 + 0.5 * (chain - 1);

  // ---- ぷるぷる（見た目だけの伸び縮み。当たり判定は丸のまま） ----
  // 強さ: 0=なし / 1=よわめ / 2.2=つよめ。ホームで切り替えて localStorage に保存する
  // つよめは揺れ幅だけでなく、小さな衝撃でも揺れ、長く揺れ続ける（減衰を弱める）
  const JELLY_LEVELS = { off: 0, weak: 1, strong: 2.2 };
  let jellyMode = localStorage.getItem('gattai-jelly') || 'weak';
  if (!(jellyMode in JELLY_LEVELS)) jellyMode = 'weak';
  const jellyPower = () => JELLY_LEVELS[jellyMode];
  const CRUSH_MS = 350; // ゲームオーバーでくしゃっとつぶれる時間

  // ---- 見分けやすさ: easy=段階の数字と色分けあり / normal=顔だけで見分ける ----
  // normal でも、写真がない段階は色の丸のまま（顔がないと見分けられないため）
  let viewMode = localStorage.getItem('gattai-mode') === 'normal' ? 'normal' : 'easy';
  const easy = () => viewMode === 'easy';
  const NORMAL_EDGE = '#ffffff'; // normal のふちどり（どの段階も同じ白）

  // ---- お邪魔ブロック（顔はラスボスの写真） ----
  // ときどきランダムな位置に上から降る（OJAMA_WARN_MS 前に「！」で予告）。
  // そばで普通のブロックが合体するとはじけて消える。お邪魔どうし（同じレベル）がくっつくと1つ大きくなる（上限なし）。
  // 大きさは段階と同じ（レベル n = 段階 n の大きさ）。
  // 消したときの点 = お邪魔の大きさの点（OJAMA_SIZE_POINTS）× 消した合体のブロックの段階（1〜6）
  // 例: 段階4の大きさのお邪魔を段階1どうしの合体で消す → 5×1 = 5点、段階5どうしで消す → 5×5 = 25点
  //     段階6の大きさのお邪魔を段階5どうしで消す → 20×5 = 100点（合体の点が増えたので、前の [2,4,8] から2.5倍にして、点全体に占める割合を保つ）
  const OJAMA_COLOR = '#5b5b66';
  const OJAMA_START_LEVEL = 4;   // 段階4の大きさで降ってくる
  const OJAMA_FIRST_MS = 8000;           // ゲーム開始から最初に降るまで（ゲーム内時間）
  const OJAMA_GAP_MS = [5000, 10000];    // その後の間隔（この範囲でランダム）
  const OJAMA_WARN_MS = 1000;
  const OJAMA_MAX = 4;                   // 同時にいられる数
  const OJAMA_POP_MARGIN = 14;           // 合体した場所からこの距離（ふち同士）までのお邪魔は消える
  const OJAMA_SIZE_POINTS = [0, 0, 0, 5, 10, 20]; // お邪魔の大きさ（レベル1〜6）ごとの点。1つ大きいと2倍（面積もほぼ2倍）
  // レベル7より上も1つごとに2倍（40, 80, …）。降ってきたお邪魔1個あたり5点のまま、何個ぶんがくっついたかで数える
  const ojamaSizePoints = level => (level <= MAX_STAGE ? OJAMA_SIZE_POINTS[level - 1]
    : OJAMA_SIZE_POINTS[MAX_STAGE - 1] * Math.pow(2, level - MAX_STAGE));
  const ojamaPoints = (level, byStage) => ojamaSizePoints(level) * byStage;

  // ---- DOM ----
  const canvas = document.getElementById('game');
  const ctx = canvas.getContext('2d');
  const layer = document.createElement('canvas'); // 境目でぼかして重ねるための下書き（画面と同じ画素数）
  const lctx = layer.getContext('2d');
  const nextCanvas = document.getElementById('next');
  const nextCtx = nextCanvas.getContext('2d');
  const scoreEl = document.getElementById('score');
  const bestEl = document.getElementById('best');
  const gameoverEl = document.getElementById('gameover');
  const legend = document.getElementById('legend');

  // ---- 効果音（Web Audio で合成。最初のタッチで有効化） ----
  const Sfx = (() => {
    let ac = null;
    function unlock() {
      if (!ac) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (AC) ac = new AC();
      }
      if (ac && ac.state === 'suspended') ac.resume();
    }
    function tone(freq, dur, type = 'sine', vol = 0.15, delay = 0, slide = 1) {
      if (!ac) return;
      const t = ac.currentTime + delay;
      const o = ac.createOscillator(), g = ac.createGain();
      o.type = type;
      o.frequency.setValueAtTime(freq, t);
      o.frequency.exponentialRampToValueAtTime(freq * slide, t + dur);
      g.gain.setValueAtTime(vol, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + dur);
      o.connect(g).connect(ac.destination);
      o.start(t); o.stop(t + dur);
    }
    return {
      unlock,
      drop: () => tone(220, 0.08, 'triangle', 0.08, 0, 0.6),
      fling: () => tone(520, 0.14, 'sine', 0.1, 0, 0.45), // はじいて飛ばしたとき（ひゅん）
      morph: () => tone(300, 0.6, 'sine', 0.07, 0, 2.2),  // 変身が始まる（ふわーん）
      ojamaWarn: () => [0, 0.16].forEach(d => tone(180, 0.12, 'square', 0.06, d)),   // ブッブー（お邪魔が来る）
      ojamaGrow: () => tone(140, 0.2, 'sawtooth', 0.07, 0, 0.7),                      // お邪魔どうしがくっついた
      ojamaPop: () => { tone(600, 0.1, 'triangle', 0.1, 0, 1.8); tone(900, 0.12, 'sine', 0.08, 0.06, 1.5); }, // お邪魔が消えた
      merge: stage => {
        const base = 330 * Math.pow(1.19, stage); // 段階が上がるほど高い音
        tone(base, 0.12, 'square', 0.07);
        tone(base * 1.5, 0.18, 'sine', 0.12, 0.05);
      },
      final: () => [523, 659, 784, 1047].forEach((f, i) => tone(f, 0.25, 'square', 0.08, i * 0.09)),
      over: () => [392, 330, 262].forEach((f, i) => tone(f, 0.3, 'triangle', 0.12, i * 0.18)),
    };
  })();

  // ---- 画面サイズ ----
  let scale = 1, dpr = 1;
  function resize() {
    const wrap = document.getElementById('stage-wrap');
    if (!wrap.clientHeight) return; // 非表示中
    const maxW = Math.min(wrap.clientWidth, 420);
    const maxH = wrap.clientHeight;
    scale = Math.min(maxW / W, maxH / H);
    dpr = window.devicePixelRatio || 1;
    canvas.style.width = W * scale + 'px';
    canvas.style.height = H * scale + 'px';
    canvas.width = Math.round(W * scale * dpr);
    canvas.height = Math.round(H * scale * dpr);
    layer.width = canvas.width;
    layer.height = canvas.height;
    nextCanvas.width = nextCanvas.height = 36 * dpr;
    sprites = new Map();
    plainSprites = new Map(); // 解像度が変わったので作り直す
  }
  window.addEventListener('resize', resize);

  // ---- 切り抜き写真の形（凸多角形）を、段階の大きさに合わせて縮尺する ----
  // 面積が同じ段階の丸の85%になるように合わせ、細長くても中心から1.3r以内に収める
  const shapes = new WeakMap(); // img -> Map(stage -> shape)
  function shapeFor(img, stage) {
    if (!img || !img.hull || img.hull.length < 3) return null;
    let byStage = shapes.get(img);
    if (!byStage) shapes.set(img, (byStage = new Map()));
    let sh = byStage.get(stage);
    if (sh) return sh;
    const r = sizeOf(stage);
    const h = img.hull;
    let a2 = 0, cx = 0, cy = 0; // 面積の重心（Matter の物体の中心と同じ）
    h.forEach(([x0, y0], i) => {
      const [x1, y1] = h[(i + 1) % h.length];
      const cr = x0 * y1 - x1 * y0;
      a2 += cr; cx += (x0 + x1) * cr; cy += (y0 + y1) * cr;
    });
    cx /= 3 * a2; cy /= 3 * a2;
    const area = Math.abs(a2) / 2;
    const far = Math.max(...h.map(([x, y]) => Math.hypot(x - cx, y - cy)));
    let k = Math.sqrt((0.85 * Math.PI * r * r) / area);
    if (far * k > 1.3 * r) k = (1.3 * r) / far;
    const verts = h.map(([x, y]) => ({ x: (x - cx) * k, y: (y - cy) * k }));
    sh = {
      verts,
      ox: -cx * k, oy: -cy * k, w: img.naturalWidth * k, h: img.naturalHeight * k, // 画像を描く位置（中心から）
      ext: far * k,
      minX: Math.min(...verts.map(v => v.x)), maxX: Math.max(...verts.map(v => v.x)),
    };
    byStage.set(stage, sh);
    return sh;
  }

  // ---- 写真ピースの絵（段階色の縁どりを一度だけ描いてキャッシュ） ----
  // 戻り値: { c: canvas, x, y, w, h }（ピース中心から見た描画位置。論理座標）
  let sprites = new Map(); // img -> Map(stage -> sprite)
  let plainSprites = new Map(); // stage -> 写真がない丸の sprite（ぷるぷる用）
  function spriteFor(img, stage, ojama = false) {
    let byStage = sprites.get(img);
    if (!byStage) sprites.set(img, (byStage = new Map()));
    const key = ojama ? 'o' + stage : stage;
    let sp = byStage.get(key);
    if (sp) return sp;
    const sh = shapeFor(img, stage);
    sp = sh ? cutSprite(img, stage, sh, ojama) : roundSprite(img, stage, ojama);
    byStage.set(key, sp);
    return sp;
  }
  // ふちどりの色: お邪魔は灰色、easy は段階の色、normal は白
  const edgeColor = (stage, ojama) => (ojama ? OJAMA_COLOR : easy() ? STAGES[stage - 1].color : NORMAL_EDGE);

  // 切り抜き写真: 形にそって段階色のふちどり（シール風）
  function cutSprite(img, stage, sh, ojama) {
    const r = sizeOf(stage);
    const color = edgeColor(stage, ojama);
    const px = scale * dpr;
    const lw = Math.max(2, r * 0.09) * px, pad = lw + 2;
    const w = Math.max(1, Math.round(sh.w * px)), h = Math.max(1, Math.round(sh.h * px));
    const sil = document.createElement('canvas'); // 形だけを段階色でぬったもの
    sil.width = w; sil.height = h;
    const sg = sil.getContext('2d');
    sg.drawImage(img, 0, 0, w, h);
    sg.globalCompositeOperation = 'source-in';
    sg.fillStyle = color;
    sg.fillRect(0, 0, w, h);
    const c = document.createElement('canvas');
    c.width = Math.ceil(w + pad * 2); c.height = Math.ceil(h + pad * 2);
    const g = c.getContext('2d');
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2;
      g.drawImage(sil, pad + Math.cos(a) * lw, pad + Math.sin(a) * lw);
    }
    g.drawImage(img, pad, pad, w, h);
    sil.width = sil.height = 0;
    return { c, x: sh.ox - pad / px, y: sh.oy - pad / px, w: c.width / px, h: c.height / px };
  }

  // 切り抜きがない（古い）写真: 丸く切り抜き＋段階色の縁
  function roundSprite(img, stage, ojama) {
    const r = sizeOf(stage);
    const color = edgeColor(stage, ojama);
    const px = Math.ceil(r * 2 * scale * dpr);
    const c = document.createElement('canvas');
    c.width = c.height = px;
    const g = c.getContext('2d');
    const k = px / (r * 2);
    g.scale(k, k);
    g.beginPath();
    g.arc(r, r, r, 0, Math.PI * 2);
    g.save();
    g.clip();
    const iw = img.naturalWidth, ih = img.naturalHeight, s = Math.min(iw, ih);
    g.drawImage(img, (iw - s) / 2, (ih - s) / 2, s, s, 0, 0, r * 2, r * 2);
    g.restore();
    const lw = Math.max(3, r * 0.14);
    g.beginPath();
    g.arc(r, r, r - lw / 2, 0, Math.PI * 2);
    g.lineWidth = lw;
    g.strokeStyle = color;
    g.stroke();
    return { c, x: -r, y: -r, w: r * 2, h: r * 2 };
  }

  // ---- 状態 ----
  // simTime はゲーム内の時計。物理を進めた分だけ進むので、ボス画面やバックグラウンド中は止まる
  let engine, pieces, score, scoreLog, aimX, current, next, lastDropAt, pendingMerges, simTime, effects, flashUntil;
  let nextOjamaAt = Infinity, ojamaWarn = null; // 次のお邪魔が降る時刻（ゲーム内時間）と、予告中のお邪魔
  let state = 'stopped'; // stopped / playing / boss / over
  let culprit = null; // ゲームオーバーの原因になったピース（赤く囲んで見せる）
  let session = 0;       // start/stop ごとに増やし、古い非同期処理を無効にする
  let images = { boss: [] };
  let hintShown = !localStorage.getItem('gattai-hint-done-v2');
  // 配点を変えたので、ベストは新しい記録として数え直す（前の配点のベストは 'gattai-best' に残る）
  const BEST_KEY = 'gattai-best-v2';
  let best = Number(localStorage.getItem(BEST_KEY) || 0);
  let bestAtStart = best;
  bestEl.textContent = best;

  const pick = list => (list && list.length ? list[Math.floor(Math.random() * list.length)] : null);
  // 段階ごとの写真から、ピースが生まれるたびにランダムに1枚選ぶ
  const makeSpec = stage => ({ stage, img: pick(images['stage' + stage]) });
  function randomSpawn() {
    const total = SPAWN_WEIGHTS.reduce((a, b) => a + b, 0);
    let r = Math.random() * total;
    for (let i = 0; i < SPAWN_WEIGHTS.length; i++) {
      r -= SPAWN_WEIGHTS[i];
      if (r < 0) return makeSpec(i + 1);
    }
    return makeSpec(1);
  }

  function buildLegend() {
    legend.innerHTML = '';
    legend.hidden = !easy(); // normal では進化表を出さない（顔の順番を覚えて遊ぶ）
    if (!easy()) return;
    STAGES.forEach((s, i) => {
      const d = 18 + i * 3;
      const span = document.createElement('span');
      const img = images['stage' + (i + 1)] && images['stage' + (i + 1)][0];
      Object.assign(span.style, {
        width: d + 'px', height: d + 'px', background: s.color,
        border: `2px solid ${s.color}`, fontSize: '10px',
      });
      if (img && img.hull) {
        Object.assign(span.style, {
          background: `url("${img.src}") center / contain no-repeat`, border: 0, borderRadius: 0,
          filter: `drop-shadow(0 0 1.5px ${s.color}) drop-shadow(0 0 1px ${s.color})`,
        });
      } else if (img) {
        span.style.backgroundImage = `url("${img.src}")`;
        span.style.backgroundSize = 'cover';
        span.style.backgroundPosition = 'center';
      } else {
        span.textContent = i + 1;
      }
      legend.appendChild(span);
      if (i < MAX_STAGE - 1) legend.appendChild(document.createTextNode('→'));
    });
  }

  function reset() {
    engine = Engine.create();
    engine.gravity.y = 1;
    const opts = { isStatic: true, friction: 0.5 };
    Composite.add(engine.world, [
      Bodies.rectangle(W / 2, H - WALL / 2, W, WALL, opts), // 床
      Bodies.rectangle(WALL / 2, H / 2, WALL, H * 2, opts),  // 左壁
      Bodies.rectangle(W - WALL / 2, H / 2, WALL, H * 2, opts), // 右壁
    ]);
    Events.on(engine, 'collisionStart', onCollide);
    Events.on(engine, 'collisionActive', onCollide);
    Events.on(engine, 'collisionStart', collectContacts);
    Events.on(engine, 'collisionActive', collectContacts);
    pieces = new Set();
    pendingMerges = [];
    effects = [];
    flashUntil = 0;
    simTime = 0;
    nextOjamaAt = OJAMA_FIRST_MS;
    ojamaWarn = null;
    culprit = null;
    score = 0;
    scoreLog = [];
    bestAtStart = best;
    aimX = W / 2;
    current = randomSpawn();
    next = randomSpawn();
    lastDropAt = -Infinity;
    state = 'playing';
    updateScore(0);
    gameoverEl.classList.remove('show');
  }

  function createPiece(spec, x, y) {
    const r = sizeOf(spec.stage);
    const opts = { restitution: 0.15, friction: 0.3, density: 0.001 };
    const sh = shapeFor(spec.img, spec.stage);
    // 切り抜き写真は輪郭の凸多角形で転がる。重心が中心になるよう作ってあるので見た目とずれない
    const body = sh ? Bodies.fromVertices(x, y, [sh.verts.map(v => ({ ...v }))], opts) : Bodies.circle(x, y, r, opts);
    body.stage = spec.stage;
    body.ojama = !!spec.ojama;
    body.img = spec.img;
    body.bornAt = simTime;
    body.overSince = null;
    body.merging = false;
    body.popAt = -Infinity;
    body.lastVel = { x: 0, y: 0 };
    body.chain = 0;          // 合体でできたブロックなら、そのときの連鎖の数
    body.readyAt = Infinity; // 合体でできたブロックが変身を終えた時刻（ゲーム内時間）
    // 網目の外周は、ふちどりまで含めた絵がすべて入る大きさにする。網目は12角形なので、辺のまん中（半径の cos15° 倍）でも入るように
    SoftBody.attach(body, ((sh ? sh.ext : r) + r * 0.12 + 1) / 0.98 / Math.cos(Math.PI / 12));
    Composite.add(engine.world, body);
    pieces.add(body);
    return body;
  }

  function removePiece(body) {
    Composite.remove(engine.world, body);
    pieces.delete(body);
  }

  // ---- 合体（段階が同じなら写真が違っても合体する） ----
  function onCollide(e) {
    for (const pair of e.pairs) {
      // 将来ポリゴン（複数パーツ）になっても親のピースを見る
      const a = pair.bodyA.parent, b = pair.bodyB.parent;
      if (!a.stage || !b.stage || a.stage !== b.stage || a.ojama !== b.ojama) continue;
      if (a.merging || b.merging) continue;
      if (a.morph || b.morph) continue; // 変身中は続けて合体しない
      a.merging = b.merging = true;
      // ふれた点（星を出す場所）。取れなければ2つの真ん中
      const sp = pair.collision && pair.collision.supports && pair.collision.supports[0];
      const cp = sp ? { x: sp.x, y: sp.y } : { x: (a.position.x + b.position.x) / 2, y: (a.position.y + b.position.y) / 2 };
      pendingMerges.push([a, b, cp]);
    }
  }

  function processMerges(now) {
    for (const [a, b, cp] of pendingMerges) {
      if (!pieces.has(a) || !pieces.has(b)) continue;
      const stage = a.stage;
      const white = takeWhite(now);
      if (a.ojama) addRing(cp.x, cp.y, OJAMA_COLOR, now, sizeOf(stage) * 0.6); // お邪魔が大きくなるのは困ること: 控えめに
      else if (stage < MAX_STAGE) addSpark(cp.x, cp.y, mergeGlow(stage + 1, false), now, sizeOf(stage + 1), white);
      const x = (a.position.x + b.position.x) / 2;
      const y = (a.position.y + b.position.y) / 2;
      removePiece(a);
      removePiece(b);
      if (a.ojama) {
        // お邪魔どうし: 1つ大きくなるだけ（得点なし）
        shockJelly(x, y, sizeOf(stage + 1) * 3.5);
        const p = createPiece(makeOjamaSpec(stage + 1), x, y);
        startMorph(p, a, b, { color: OJAMA_COLOR, n: 8 + stage * 2, sfx: () => Sfx.ojamaGrow() }, false);
        Body.setVelocity(p, { x: 0, y: -1 });
        continue;
      }
      const chain = chainOf(a, b);
      popOjamaNear(x, y, STAGES[Math.min(stage, MAX_STAGE - 1)].r, now, a, b, stage);
      if (stage === MAX_STAGE) {
        const pts = Math.round(FINAL_BONUS * chainRate(chain));
        addBurst(x, y, mergeGlow(stage, false), 40, now);
        if (chain > 1) addText(x, y - 34, chain + 'れんさ！', now, 22);
        addText(x, y, '+' + pts, now, 28);
        updateScore(pts, 'final', chain);
        Sfx.final();
        startBossEvent(now);
        break; // 残りの合体はボス戦のあとで
      }
      shockJelly(x, y, sizeOf(stage + 1) * 3.5);
      const p = createPiece(makeSpec(stage + 1), x, y);
      startMorph(p, a, b, { color: mergeGlow(stage + 1, false), n: 10 + stage * 3, sfx: () => Sfx.merge(stage + 1) }, white);
      Body.setVelocity(p, { x: 0, y: -1 });
      p.chain = chain;
      const pts = Math.round(MERGE_POINTS[stage] * chainRate(chain));
      updateScore(pts, 'merge' + (stage + 1), chain);
      if (chain > 1) addText(x, y - sizeOf(stage + 1) - 22 - stage * 2, chain + 'れんさ！', now, 16 + chain * 2 + stage * 2);
      addText(x, y - sizeOf(stage + 1), '+' + pts, now, 14 + stage * 2 + Math.min(pts, 120) / 12); // 点が大きいほど大きな字
      Sfx.morph();
    }
    pendingMerges = pendingMerges.filter(([a, b]) => pieces.has(a) && pieces.has(b));
    if (state === 'playing') pendingMerges = [];
  }

  // この合体が何連鎖めか。a, b のどちらかが「合体でできて、変身を終えたばかり」で、
  // もう片方がそれより前からあったなら、そのブロックの連鎖＋1。そうでなければ1
  function chainOf(a, b) {
    let c = 1;
    for (const [x, y] of [[a, b], [b, a]]) {
      if (!x.chain || simTime - x.readyAt > CHAIN_WINDOW_MS) continue;
      if (y.bornAt >= x.readyAt) continue; // 変身が終わってから落としたブロック
      c = Math.max(c, Math.min(CHAIN_MAX, x.chain + 1));
    }
    return c;
  }

  // ---- 合体の変身 ----
  // 1) ふれた瞬間: 2つが次の段階の色でピカッと光り、ふれた点に星が出る
  // 2) 最初の MORPH_GROW_MS: 2つは真ん中へ吸い寄せられて消え、新しいブロックの当たり判定が
  //    できあがる大きさまで広がって周りを押しのける（場所を確保する）
  // 3) あとは光る輪郭の中で、ぼかした境目が下から上へ動き、前の写真が次の写真に塗り替わる
  const easeInOut = t => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);
  const easeOut = t => 1 - (1 - t) * (1 - t);
  // 合体の光の色: easy は次の段階の色、normal は段階が分からないよう白、お邪魔は明るい灰色
  // 強い白い光は画面全体で WHITE_GAP_MS に1回まで（毎秒3回以下。光の点滅に弱い子への配慮）。
  // 端末で「視差効果を減らす」が有効なら、白い光と大きな光は出さない
  const WHITE_GAP_MS = 333;
  const calm = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  let lastWhiteAt = -Infinity;
  function takeWhite(now) {
    if (calm || now - lastWhiteAt < WHITE_GAP_MS) return false;
    lastWhiteAt = now;
    return true;
  }
  const mergeGlow = (stage, ojama) => (ojama ? '#c9c9d6' : easy() ? STAGES[stage - 1].color : '#ffffff');
  // white: ふれた瞬間に元の2つを白くピカッとさせてよいか（回数制限）
  function startMorph(p, a, b, done, white) {
    const f0 = sizeOf(a.stage) / sizeOf(p.stage); // 元の大きさから始める
    Body.scale(p, f0, f0);
    const ghost = q => ({ spec: { stage: q.stage, img: q.img, ojama: q.ojama }, x: q.position.x, y: q.position.y, angle: q.angle });
    p.morph = {
      t0: simTime, dur: MORPH_MS, f0, f: f0, g: 0, t: 0,
      from: [ghost(a), ghost(b)], old: ghost(a).spec, glow: mergeGlow(p.stage, p.ojama), done, white,
    };
  }
  function updateMorphs() {
    for (const p of pieces) {
      const m = p.morph;
      if (!m) continue;
      const el = simTime - m.t0;
      const t = Math.min(1, el / m.dur);
      const g = Math.min(1, el / MORPH_GROW_MS);
      const f = m.f0 + (1 - m.f0) * easeOut(g);
      if (f !== m.f) Body.scale(p, f / m.f, f / m.f);
      m.f = f;
      m.g = g;
      m.t = t;
      if (t >= 1) {
        p.morph = null;
        p.readyAt = simTime;
        p.popAt = performance.now();
        SoftBody.kick(p, (ux, uy, w) => [ux * w * 2.2 * jellyPower(), uy * w * 2.2 * jellyPower()]); // 変身完了でぽよん
        finishMorphFx(p, m);
        m.done.sfx();
      }
    }
  }

  // 完成の瞬間: 白くピカッ（回数制限あり）、後ろに大きな光、衝撃の輪、粒
  function finishMorphFx(p, m) {
    const tn = performance.now();
    const { x, y } = p.position, r = sizeOf(p.stage);
    if (p.ojama) { addBurst(x, y, m.done.color, m.done.n, tn); return; } // お邪魔は控えめ
    if (takeWhite(tn)) p.flashAt = tn;
    addBurst(x, y, m.done.color, Math.round(m.done.n * 1.6), tn);
    addPop(x, y, m.glow, tn, r);
  }
  // 変身を途中で終わらせて完成形にする（ゲームオーバーなど。演出なし）
  function endMorphNow(p) {
    const m = p.morph;
    if (!m) return;
    if (m.f !== 1) Body.scale(p, 1 / m.f, 1 / m.f);
    p.morph = null;
  }

  // 変身中のブロックを描く
  function drawMorphing(p, now) {
    const m = p.morph, k = scale * dpr;
    const cx = p.position.x, cy = p.position.y;
    const R = p.mesh.R * m.f; // ふちどりまで入る半径（網目の外周）
    // 元の2つ: ふれた瞬間に強く光り、場所を確保するあいだに真ん中へ吸い寄せられて消える
    if (m.g < 1) {
      const e = easeOut(m.g);
      ctx.save();
      ctx.shadowColor = m.glow;
      ctx.shadowBlur = Math.min(20 * k, 40) * (1 - m.g * 0.6); // 重くならないよう上限つき
      for (const g of m.from) {
        const x = g.x + (cx - g.x) * e, y = g.y + (cy - g.y) * e;
        drawPiece(ctx, g.spec, x, y, g.angle, 1 - m.g, 1 - 0.2 * e, 1, 1, false);
      }
      ctx.restore();
      // 形にそって白く光らせる（ピカッ。回数制限で出さないこともある）
      if (m.white) for (const g of m.from) {
        const x = g.x + (cx - g.x) * e, y = g.y + (cy - g.y) * e;
        const gr = sizeOf(g.spec.stage) * 1.3;
        tint(layerBox(x, y, gr), lg => drawPiece(lg, g.spec, x, y, g.angle, 1, 1 - 0.2 * e, 1, 1, false), '#fff', (1 - m.g) * 0.85);
      }
    }
    // 境目の高さ（論理座標）。場所の確保が終わってから、形の下端→上端へ一定の速さで動く
    const gf = Math.min(0.9, MORPH_GROW_MS / m.dur);
    const u = Math.max(0, (m.t - gf) / (1 - gf));
    const soft = sizeOf(p.stage) * m.f * 0.35;
    const yb = cy + R + soft / 2 - (2 * R + soft) * u;
    const box = layerBox(cx, cy, R * 1.5); // ぷるぷるで網目が広がっても入る範囲
    if (!box) return;
    // 境目より下だけ残す（次の写真） / 上だけ残す（前の写真）
    const cut = below => (lg) => {
      const gr = lg.createLinearGradient(0, yb - soft / 2, 0, yb + soft / 2);
      gr.addColorStop(0, below ? 'rgba(0,0,0,0)' : 'rgba(0,0,0,1)');
      gr.addColorStop(1, below ? 'rgba(0,0,0,1)' : 'rgba(0,0,0,0)');
      return gr;
    };
    const paintNew = lg => drawBody(lg, p, now, 1, false, true);
    if (u > 0) withLayer(box, paintNew, 'destination-in', cut(true));
    // 前の写真。新しい大きさに合わせて広げ、場所を確保するあいだにあらわれる
    const oldZoom = (sizeOf(p.stage) / sizeOf(m.old.stage)) * m.f;
    const paintOld = lg => drawPiece(lg, m.old, cx, cy, p.angle, Math.min(1, m.g * 1.2), oldZoom, 1, 1, false);
    if (u < 1) withLayer(box, paintOld, 'destination-in', cut(false));
    // 境目を光の帯にする（形の中だけ。光が下から上へ走る）
    if (m.g >= 1 && u < 1) {
      const band = lg => {
        const gr = lg.createLinearGradient(0, yb - soft, 0, yb + soft);
        gr.addColorStop(0, 'rgba(255,255,255,0)');
        gr.addColorStop(0.5, m.glow);
        gr.addColorStop(1, 'rgba(255,255,255,0)');
        return gr;
      };
      withLayer(box, u > 0.5 ? paintNew : paintOld, 'source-in', band, 'lighter', 0.85);
    }
  }

  // ---- 下書き（layer）を使って、形にそって光らせたり、境目でぼかしたりする ----
  // 中心 (x, y)、半径 r のまわりの範囲（画素）。画面の外なら null
  function layerBox(x, y, r) {
    const k = scale * dpr;
    const bx = Math.max(0, Math.floor((x - r) * k)), by = Math.max(0, Math.floor((y - r) * k));
    const bw = Math.min(layer.width - bx, Math.ceil(r * 2 * k)), bh = Math.min(layer.height - by, Math.ceil(r * 2 * k));
    return bw > 0 && bh > 0 ? { bx, by, bw, bh } : null;
  }
  // paint で描いたものに、op（destination-in / source-in）で fill を重ねてから、画面へ mode で写す
  function withLayer(box, paint, op, fill, mode = 'source-over', alpha = 1) {
    if (!box) return;
    const k = scale * dpr, { bx, by, bw, bh } = box;
    lctx.setTransform(1, 0, 0, 1, 0, 0);
    lctx.globalCompositeOperation = 'source-over';
    lctx.globalAlpha = 1;
    lctx.shadowBlur = 0;
    lctx.clearRect(bx, by, bw, bh);
    lctx.setTransform(k, 0, 0, k, 0, 0);
    paint(lctx);
    lctx.globalAlpha = 1;
    lctx.globalCompositeOperation = op;
    lctx.fillStyle = typeof fill === 'function' ? fill(lctx) : fill;
    lctx.fillRect(bx / k, by / k, bw / k, bh / k);
    lctx.globalCompositeOperation = 'source-over';
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = mode;
    ctx.globalAlpha = alpha;
    ctx.drawImage(layer, bx, by, bw, bh, bx, by, bw, bh);
    ctx.restore();
  }
  // 形にそって color で光らせる
  function tint(box, paint, color, alpha) {
    if (alpha > 0.01) withLayer(box, paint, 'source-in', color, 'lighter', alpha);
  }

  // ---- 合体の光の演出 ----
  // ふれた点: 星＋広がる輪＋まわりがパッと明るくなる。r: できあがるブロックの半径
  function addSpark(x, y, color, now, r = 30, light = true) {
    effects.push({ kind: 'spark', x, y, color, born: now, life: 500, size: r });
    if (light && !calm) effects.push({ kind: 'flash', x, y, color, born: now, life: 380, size: r * 1.4 });
  }
  function addRing(x, y, color, now, r) {
    effects.push({ kind: 'ring', x, y, color, born: now, life: 360, size: r });
  }
  // 変身完了: 衝撃の輪と、大きな光
  function addPop(x, y, color, now, r) {
    // 大きな光はブロックの後ろ（後光）にして、新しい顔を隠さない。大きさには上限
    if (!calm) effects.push({ kind: 'flash', back: true, x, y, color, born: now, life: 520, size: Math.min(r * 1.7, r + 60) });
    effects.push({ kind: 'ring', x, y, color, born: now, life: 480, size: r });
    effects.push({ kind: 'ring', x, y, color: '#fff', born: now + 90, life: 420, size: r * 0.8 });
  }

  // 合体したブロック（a, b）にふれていた、または合体した場所のすぐそばにいるお邪魔をはじけさせる
  // r: 合体でできたブロックの半径 / byStage: 合体したブロック（a, b）の段階。高いほど点が多い
  function popOjamaNear(x, y, r, now, a, b, byStage) {
    for (const o of [...pieces]) {
      if (!o.ojama || o.merging) continue;
      const touched = o.touch && (o.touch.has(a) || o.touch.has(b));
      const or = sizeOf(o.stage);
      if (!touched && Math.hypot(o.position.x - x, o.position.y - y) > r + or + OJAMA_POP_MARGIN) continue;
      removePiece(o);
      addBurst(o.position.x, o.position.y, OJAMA_COLOR, 18 + o.stage * 3, now);
      addSpark(o.position.x, o.position.y, '#ffd23f', now, sizeOf(o.stage), takeWhite(now));
      const pts = ojamaPoints(o.stage, byStage);
      updateScore(pts, 'ojama');
      addText(o.position.x, o.position.y - 10, 'バイバイ！', now, 14 + o.stage);
      addText(o.position.x, o.position.y + 14 + o.stage, '+' + pts, now, 16 + Math.min(pts, 48) / 3); // 点が大きいほど大きな字
      Sfx.ojamaPop();
    }
  }

  // ---- お邪魔ブロックが降ってくる（ゲーム内時間で数える） ----
  const makeOjamaSpec = level => ({ stage: level, ojama: true, img: pick(images.boss) });
  const randBetween = ([a, b]) => a + Math.random() * (b - a);
  function updateOjama() {
    if (simTime < nextOjamaAt) return;
    if (!ojamaWarn) {
      let n = 0;
      for (const p of pieces) if (p.ojama) n++;
      if (n >= OJAMA_MAX) { nextOjamaAt = simTime + 5000; return; } // 多すぎるときは少し待つ
      const spec = makeOjamaSpec(OJAMA_START_LEVEL);
      const sh = shapeFor(spec.img, spec.stage);
      const r = sizeOf(spec.stage);
      const left = sh ? -sh.minX : r, right = sh ? sh.maxX : r;
      const x = WALL + left + Math.random() * (W - WALL * 2 - left - right);
      ojamaWarn = { spec, x, at: simTime + OJAMA_WARN_MS };
      Sfx.ojamaWarn();
      return;
    }
    if (simTime < ojamaWarn.at) return;
    const p = createPiece(ojamaWarn.spec, ojamaWarn.x, DROP_Y - 20);
    Body.setVelocity(p, { x: 0, y: 2 });
    ojamaWarn = null;
    nextOjamaAt = simTime + randBetween(OJAMA_GAP_MS);
  }

  // ---- 演出（実時間で動く） ----
  function addBurst(x, y, color, n, now) {
    for (let i = 0; i < n; i++) {
      const ang = Math.random() * Math.PI * 2, sp = 1.5 + Math.random() * 3;
      effects.push({ kind: 'dot', x, y, vx: Math.cos(ang) * sp, vy: Math.sin(ang) * sp - 1, color, born: now, life: 500 + Math.random() * 300, size: 2 + Math.random() * 3 });
    }
  }
  function addText(x, y, text, now, size) {
    effects.push({ kind: 'text', x, y, text, born: now, life: 800, size });
  }

  function updateScore(add, kind = 'other', chain = 1) {
    score += add;
    if (add) scoreLog.push({ kind, pts: add, chain, t: simTime });
    scoreEl.textContent = score;
    if (score > best) {
      best = score;
      bestEl.textContent = best;
      localStorage.setItem(BEST_KEY, best);
    }
  }

  // ---- ボス戦（中身は呼び出し側の onBoss に任せる。Issue #5 で差し替え） ----
  async function startBossEvent(now) {
    state = 'boss';
    flashUntil = now + 500;
    const my = session;
    await new Promise(r => setTimeout(r, 600)); // 白く光る演出を見せてから
    if (my !== session) return;
    const face = pick(images.boss);
    const res = await (api.onBoss ? api.onBoss({ face, images }) : Promise.resolve());
    if (my !== session || state !== 'boss') return;
    state = 'playing';
    // ボスに与えたダメージ分のボーナス
    if (res && res.bonus > 0) {
      updateScore(res.bonus, 'boss');
      addText(W / 2, H / 2, 'ボーナス +' + res.bonus, performance.now(), 26);
      Sfx.final();
    }
  }

  // 触れている所を記録する（ぷるぷるのへこみ用）。めり込みが深いほど強くへこむ
  function collectContacts(e) {
    for (const pair of e.pairs) {
      const col = pair.collision;
      const n = col.supportCount !== undefined ? col.supportCount : col.supports.length;
      if (!n) continue;
      let x = 0, y = 0;
      for (let i = 0; i < n; i++) { x += col.supports[i].x; y += col.supports[i].y; }
      x /= n; y /= n;
      const a = pair.bodyA.parent, b = pair.bodyB.parent;
      // お邪魔がふれている普通のブロックを覚えておく（そのブロックが合体したらお邪魔が消える）
      if (a.ojama && b.stage && !b.ojama) (a.touch || (a.touch = new Set())).add(b);
      if (b.ojama && a.stage && !a.ojama) (b.touch || (b.touch = new Set())).add(a);
      if (a.mesh) SoftBody.addContact(a, x, y, col.depth);
      if (b.mesh) SoftBody.addContact(b, x, y, col.depth);
    }
  }

  // 速度の急な変化（着地・ぶつかり）と触れている所から、網目を動かす。ゲーム内時間で進む
  function updateJelly() {
    const power = jellyPower();
    // 重力の分は差し引く（自由落下中はゆがまず、床や他のピースに乗ると重みでつぶれる）
    const g = engine.gravity.y * engine.gravity.scale * STEP * STEP;
    for (const p of pieces) {
      const v = p.velocity;
      const ax = v.x - p.lastVel.x, ay = v.y - p.lastVel.y - g;
      p.lastVel = { x: v.x, y: v.y };
      SoftBody.step(p, ax, ay, power);
    }
  }
  // 合体の衝撃で、まわりのピースは衝撃の来た側がへこむ（近いほど大きく）
  function shockJelly(x, y, radius) {
    const power = jellyPower();
    if (!power) return;
    for (const p of pieces) {
      const dx = p.position.x - x, dy = p.position.y - y;
      const d = Math.hypot(dx, dy);
      if (d >= radius || d < 1) continue;
      const nx = dx / d, ny = dy / d, amt = 3 * power * (1 - d / radius) * (1.5 - Math.min(p.stage, MAX_STAGE) * 0.17);
      SoftBody.kick(p, (ux, uy, w) => {
        const facing = Math.max(0, -(ux * nx + uy * ny)); // 衝撃の来た側ほど強く押される
        return [nx * amt * w * facing, ny * amt * w * facing];
      });
    }
  }
  // 構えているピース（まだ物理の外）の揺れ。指で左右に振ると横に伸び、ばねで戻る
  let held = { jelly: 0, jellyV: 0, lastX: null };
  function updateHeldJelly(x) {
    const power = jellyPower();
    if (!power) { held.jelly = held.jellyV = 0; held.lastX = x; return; }
    if (held.lastX !== null) held.jellyV += Math.min(Math.abs(x - held.lastX), 30) * 0.0025;
    held.lastX = x;
    held.jellyV += -0.12 * held.jelly - (0.12 / Math.sqrt(power)) * held.jellyV;
    held.jelly = Math.max(-0.28, Math.min(0.28, held.jelly + held.jellyV));
  }
  function heldSquash() {
    const j = held.jelly * jellyPower();
    return [Math.min(1 + j, 1.6), Math.max(1 - j, 0.5)];
  }

  // ゲームオーバーでくしゃっとつぶれる倍率 [横, 縦]
  function crush(p, now) {
    const power = jellyPower();
    if (!power || state !== 'over' || p.crushAt === undefined) return [1, 1];
    const t = Math.min(1, (now - p.crushAt) / CRUSH_MS);
    const e = 1 - Math.pow(1 - t, 3);
    const wob = Math.sin(t * Math.PI * 3) * (1 - t) * 0.08;
    const k = Math.min(power, 1.4);
    return [1 + (0.22 + wob) * e * k, Math.max(0.5, 1 - (0.32 + wob) * e * k)];
  }

  // ---- ゲームオーバー判定（ゲーム内時間で計る） ----
  function checkGameOver() {
    for (const p of pieces) {
      if (simTime - p.bornAt < 1000) continue; // 落としたばかりのピースは対象外
      if (p.bounds.min.y < LINE_Y) {
        if (p.overSince === null) p.overSince = simTime;
        if (simTime - p.overSince > OVER_LIMIT_MS) { culprit = p; return gameOver(); }
      } else {
        p.overSince = null;
      }
    }
  }

  function gameOver() {
    state = 'over';
    const now = performance.now();
    for (const p of pieces) endMorphNow(p); // 変身中のものは完成形にしてからつぶす
    for (const p of pieces) p.crushAt = now + Math.random() * 120; // 全員くしゃっ（少しずらす）
    Sfx.over();
    document.getElementById('final-score').textContent = score;
    document.getElementById('final-best').textContent = best;
    document.getElementById('new-record').hidden = !(score > bestAtStart && score > 0);
    // なぜ終わったのかを書く（赤い線の上に OVER_LIMIT_MS いたブロックがあった）
    const sec = OVER_LIMIT_MS / 1000;
    document.getElementById('over-reason').textContent = culprit
      ? (culprit.ojama ? 'お邪魔ブロック' : 'ブロック') + `が赤い線の上に${sec}秒いたよ`
      : '';
    gameoverEl.classList.add('show');
  }
  document.getElementById('retry').addEventListener('click', reset);

  // ---- 操作 ----
  function toLogicalX(clientX) {
    const rect = canvas.getBoundingClientRect();
    return (clientX - rect.left) / scale;
  }
  function toLogicalY(clientY) {
    const rect = canvas.getBoundingClientRect();
    return (clientY - rect.top) / scale;
  }
  // 指の軌跡（直近だけ）。離した瞬間の速さと向きを出すのに使う
  let trail = [];
  function track(e) {
    const t = e.timeStamp;
    trail.push({ t, x: toLogicalX(e.clientX), y: toLogicalY(e.clientY) });
    trail = trail.filter(s => t - s.t <= FLICK_WINDOW_MS);
  }
  // 速さが足りなければ null（真下に落とす）。上向きの分は無視する
  function flickVelocity() {
    if (trail.length < 2) return null;
    const a = trail[0], b = trail[trail.length - 1];
    const dt = b.t - a.t;
    if (dt < 8) return null;
    const vx = (b.x - a.x) / dt, vy = Math.max(0, (b.y - a.y) / dt);
    const speed = Math.hypot(vx, vy);
    if (speed < FLICK_MIN) return null;
    const k = Math.min(speed * FLICK_GAIN * STEP, FLICK_MAX) / speed;
    return { x: vx * k, y: vy * k };
  }
  // 構える高さ。大きいブロック（段階4）は上が画面からはみ出さないよう少し下げる
  function holdY(spec) {
    const sh = shapeFor(spec.img, spec.stage);
    return Math.max(DROP_Y, (sh ? sh.ext : sizeOf(spec.stage)) + 4);
  }
  function clampAim(x) {
    const r = sizeOf(current.stage);
    const sh = shapeFor(current.img, current.stage);
    const left = sh ? -sh.minX : r, right = sh ? sh.maxX : r;
    return Math.max(WALL + left, Math.min(W - WALL - right, x));
  }
  canvas.addEventListener('pointerdown', (e) => {
    if (!e.isPrimary) return;
    Sfx.unlock();
    canvas.setPointerCapture(e.pointerId);
    aimX = toLogicalX(e.clientX);
    trail = [];
    track(e);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!e.isPrimary) return;
    aimX = toLogicalX(e.clientX);
    // まとめて届いた途中の点も使うと、速いフリックの速さが正確になる
    const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [];
    (evs.length ? evs : [e]).forEach(track);
  });
  canvas.addEventListener('pointerup', (e) => {
    if (!e.isPrimary) return;
    aimX = toLogicalX(e.clientX);
    track(e);
    drop(flickVelocity());
    trail = [];
  });
  canvas.addEventListener('pointercancel', () => { trail = []; });
  window.addEventListener('keydown', (e) => {
    if (state !== 'playing') return;
    Sfx.unlock();
    if (e.key === 'ArrowLeft') aimX = clampAim(aimX) - 12;
    if (e.key === 'ArrowRight') aimX = clampAim(aimX) + 12;
    if (e.key === ' ' || e.key === 'ArrowDown') drop();
  });

  function canDrop(now) {
    return state === 'playing' && now - lastDropAt > DROP_COOLDOWN_MS;
  }
  function drop(fling = null) {
    const now = performance.now();
    if (!canDrop(now)) return;
    const p = createPiece(current, clampAim(aimX), holdY(current));
    if (fling) {
      Body.setVelocity(p, fling);
      Body.setAngularVelocity(p, fling.x * 0.012); // 横に飛ばすと少し回る
      p.lastVel = { ...fling }; // 投げた瞬間はぷるんとさせない（ぶつかったときに揺れる）
      Sfx.fling();
    } else {
      Sfx.drop();
    }
    // 構えていた揺れを、落としたピースに引き継ぐ
    const hj = held.jelly * jellyPower() * p.mesh.R * 0.5;
    if (hj) SoftBody.kick(p, (ux, uy, w) => [ux * hj * w * 0.3, -uy * hj * w * 0.3]);
    held.jelly = held.jellyV = 0;
    current = next;
    next = randomSpawn();
    lastDropAt = now;
    if (hintShown) {
      hintShown = false;
      localStorage.setItem('gattai-hint-done-v2', '1');
    }
  }

  // ---- 描画 ----
  // badges: 配列を渡すと、バッジをその場で描かずに積んでおく（あとでまとめて一番上に描く）
  function drawPiece(g, spec, x, y, angle = 0, alpha = 1, zoom = 1, sx = 1, sy = 1, badges = null) {
    const r = sizeOf(spec.stage);
    const color = spec.ojama ? OJAMA_COLOR : STAGES[spec.stage - 1].color;
    g.save();
    g.globalAlpha = alpha;
    // 下端を床に付けたまま伸び縮みさせる（つぶれても沈んで見えないように）
    g.translate(x, y + r * zoom * (1 - sy));
    g.scale(zoom, zoom);
    g.save();
    g.scale(sx, sy); // 伸び縮みは画面の縦横方向。写真は回転しても形は縦横につぶれる
    g.rotate(angle);
    if (spec.img) {
      const sp = spriteFor(spec.img, spec.stage, spec.ojama);
      g.drawImage(sp.c, sp.x, sp.y, sp.w, sp.h);
    } else {
      g.beginPath();
      g.arc(0, 0, r, 0, Math.PI * 2);
      g.fillStyle = color;
      g.fill();
      g.lineWidth = 2;
      g.strokeStyle = 'rgba(0,0,0,.15)';
      g.stroke();
      g.beginPath();
      g.arc(-r * 0.35, -r * 0.35, r * 0.2, 0, Math.PI * 2);
      g.fillStyle = 'rgba(255,255,255,.45)';
      g.fill();
      g.fillStyle = '#fff';
      g.font = `800 ${Math.max(12, r * 0.8)}px system-ui, sans-serif`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText(spec.ojama ? '×' : spec.stage, 0, r * 0.05);
    }
    g.restore();
    g.restore();
    if (spec.img && easy() && !spec.ojama) {
      const b = [spec.stage, x, y + r * zoom * (1 - sy), zoom, sx, sy];
      if (badges) badges.push(b); else if (badges !== false) drawBadge(g, ...b); // false: 数字を出さない
    }
  }

  // 写真のときは、回転しない段階バッジを右上に付ける（位置だけ形に合わせ、バッジ自体は変形しない）
  // x, y: 伸び縮みの中心
  function drawBadge(g, stage, x, y, zoom, sx, sy) {
    const { r, color } = STAGES[stage - 1];
    const br = Math.max(7, r * 0.28);
    g.save();
    g.translate(x, y);
    g.scale(zoom, zoom);
    const bx = r * 0.72 * sx, by = -r * 0.72 * sy;
    g.beginPath();
    g.arc(bx, by, br, 0, Math.PI * 2);
    g.fillStyle = color;
    g.fill();
    g.lineWidth = 1.5;
    g.strokeStyle = '#fff';
    g.stroke();
    g.fillStyle = '#fff';
    g.font = `800 ${br * 1.3}px system-ui, sans-serif`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(stage, bx, by + br * 0.05);
    g.restore();
  }

  // 写真がない段階の丸を、網目でゆがめられるよう画像にしておく
  function plainSprite(stage, ojama = false) {
    const key = ojama ? 'o' + stage : stage;
    let sp = plainSprites.get(key);
    if (sp) return sp;
    const r = sizeOf(stage);
    const px = scale * dpr, pad = 2;
    const c = document.createElement('canvas');
    c.width = c.height = Math.ceil((r + pad) * 2 * px);
    const g = c.getContext('2d');
    g.scale(px, px);
    drawPiece(g, { stage, img: null, ojama }, r + pad, r + pad);
    sp = { c, x: -(r + pad), y: -(r + pad), w: c.width / px, h: c.height / px };
    plainSprites.set(key, sp);
    return sp;
  }

  function popZoom(p, now) {
    const t = (now - p.popAt) / 220;
    return t >= 0 && t < 1 ? 1 + 0.25 * Math.sin(t * Math.PI) : 1;
  }

  // 1つのピースを描く（g: 描く先。badges は drawPiece と同じ）
  // peek=true: 同じフレームで2回目以降に描くとき（網目の動きの記録と描画キャッシュを触らない）
  function drawBody(g, p, now, alpha, badges, peek = false) {
    const shake = p.overSince !== null ? Math.sin(now / 30) * 1.5 : 0;
    const [sx, sy] = crush(p, now);
    const zoom = p.morph ? p.morph.f : popZoom(p, now);
    if (p.mesh.active && jellyPower()) {
      // 揺れている間だけ網目でゆがめて描く（止まっているときは軽い普通の描き方）
      const x = p.position.x + shake, y = p.position.y, r = sizeOf(p.stage);
      g.globalAlpha = alpha;
      SoftBody.draw(g, p, p.img ? spriteFor(p.img, p.stage, p.ojama) : plainSprite(p.stage, p.ojama), x, y, zoom, sx, sy, y + r * zoom, scale * dpr, peek);
      g.globalAlpha = 1;
      if (badges && p.img && easy() && !p.ojama) badges.push([p.stage, x, y + r * zoom * (1 - sy), zoom, sx, sy]);
    } else {
      drawPiece(g, p, p.position.x + shake, p.position.y, p.angle, alpha, zoom, sx, sy, badges);
    }
  }

  // 白い光は明るい背景に溶けるので、影は薄い暗い色にする
  const shade = c => (c === '#ffffff' || c === '#fff' ? 'rgba(0,0,0,.3)' : c);
  // 演出を描く。back=true: ブロックの後ろに出すもの（後光）、false: 前に出すもの
  function drawEffects(now, back) {
    for (const f of effects) {
      if (!!f.back !== back) continue;
      const t = (now - f.born) / f.life;
      if (t < 0) continue; // 少し遅れて出る演出
      ctx.save();
      ctx.globalAlpha = 1 - t;
      if (f.kind === 'flash') {
        // まわりがパッと明るくなる光（重ねるほど明るくなる描き方）
        const rr = f.size * (0.5 + 0.7 * easeOut(t));
        const gr = ctx.createRadialGradient(f.x, f.y, 0, f.x, f.y, rr);
        gr.addColorStop(0, 'rgba(255,255,255,0.95)');
        gr.addColorStop(0.35, f.color);
        gr.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = (1 - t) * 0.8;
        ctx.fillStyle = gr;
        ctx.beginPath();
        ctx.arc(f.x, f.y, rr, 0, Math.PI * 2);
        ctx.fill();
      } else if (f.kind === 'ring') {
        // 衝撃の輪
        ctx.strokeStyle = f.color;
        ctx.shadowColor = shade(f.color);
        ctx.shadowBlur = Math.min(12 * scale * dpr, 24);
        ctx.lineWidth = 7 * (1 - t) + 1;
        ctx.beginPath();
        ctx.arc(f.x, f.y, f.size * (1 + 0.9 * easeOut(t)), 0, Math.PI * 2);
        ctx.stroke();
      } else if (f.kind === 'spark') {
        // 広がる輪と、きらっと光る星（大きいブロックほど大きく）
        const z = Math.max(1, f.size / 30);
        ctx.strokeStyle = f.color;
        ctx.lineWidth = (4 * (1 - t) + 1) * z;
        ctx.beginPath();
        ctx.arc(f.x, f.y, (8 + 34 * easeOut(t)) * z, 0, Math.PI * 2);
        ctx.stroke();
        const sz = 22 * z * (1 - t * 0.6);
        ctx.translate(f.x, f.y);
        ctx.rotate(t * 1.2);
        ctx.fillStyle = '#fff';
        ctx.shadowColor = shade(f.color);
        ctx.shadowBlur = Math.min(10 * scale * dpr, 20);
        ctx.beginPath();
        for (let i = 0; i < 8; i++) {
          const an = (i / 8) * Math.PI * 2, d = i % 2 ? sz * 0.25 : sz;
          ctx.lineTo(Math.cos(an) * d, Math.sin(an) * d);
        }
        ctx.closePath();
        ctx.fill();
      } else if (f.kind === 'dot') {
        const dt = (now - f.born) / 16;
        ctx.fillStyle = f.color;
        ctx.beginPath();
        ctx.arc(f.x + f.vx * dt, f.y + f.vy * dt + 0.04 * dt * dt, f.size, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.font = `900 ${f.size}px system-ui, sans-serif`;
        ctx.textAlign = 'center';
        ctx.lineWidth = 4;
        ctx.strokeStyle = '#fff';
        const y = f.y - 30 * t;
        ctx.strokeText(f.text, f.x, y);
        ctx.fillStyle = '#3b2a1a';
        ctx.fillText(f.text, f.x, y);
      }
      ctx.restore();
    }
  }

  // 線を超えているピースに「あと何秒」のタイマーを出す（線の上、そのピースの真上）
  function drawOverCountdown(now) {
    const overs = [...pieces].filter(p => p.overSince !== null);
    if (!overs.length) return;
    for (const p of overs) {
      const left = Math.max(0, OVER_LIMIT_MS - (simTime - p.overSince));
      const x = Math.max(WALL + 18, Math.min(W - WALL - 18, p.position.x)), y = LINE_Y;
      ctx.save();
      ctx.fillStyle = '#fff';
      ctx.beginPath();
      ctx.arc(x, y, 16, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#e63946';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.arc(x, y, 14, -Math.PI / 2, -Math.PI / 2 + (Math.PI * 2 * left) / OVER_LIMIT_MS);
      ctx.stroke();
      ctx.fillStyle = '#e63946';
      ctx.font = '900 16px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(Math.ceil(left / 1000)), x, y + 1);
      ctx.restore();
    }
    // 何が起きているかを言葉でも出す（点滅）
    if (Math.floor(now / 300) % 2) {
      ctx.save();
      const msg = '線の上にいるよ！ おりないとゲームオーバー';
      ctx.font = '800 13px system-ui, sans-serif';
      const tw = ctx.measureText(msg).width + 20, by = LINE_Y + 22;
      ctx.fillStyle = 'rgba(230,57,70,.92)';
      ctx.beginPath();
      ctx.roundRect ? ctx.roundRect((W - tw) / 2, by, tw, 24, 12) : ctx.rect((W - tw) / 2, by, tw, 24);
      ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(msg, W / 2, by + 12.5);
      ctx.restore();
    }
  }
  // ゲームオーバーの原因になったピースを赤い丸で囲む
  function drawCulprit(now) {
    if (!pieces.has(culprit)) return;
    const { x, y } = culprit.position, r = sizeOf(culprit.stage);
    ctx.save();
    ctx.strokeStyle = '#e63946';
    ctx.lineWidth = 4 + Math.sin(now / 150) * 1.5;
    ctx.setLineDash([10, 6]);
    ctx.beginPath();
    ctx.arc(x, y, r * 1.25 + 6, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  function draw(now) {
    const k = scale * dpr;
    ctx.setTransform(k, 0, 0, k, 0, 0);
    ctx.clearRect(0, 0, W, H);
    // 箱
    ctx.fillStyle = '#f3dfc0';
    ctx.fillRect(WALL, 0, W - WALL * 2, H - WALL);

    // 積み上がり警告: 一番高いピースがラインに近づくほど上部が赤くなる
    let highest = Infinity;
    for (const p of pieces) if (simTime - p.bornAt >= 1000) highest = Math.min(highest, p.bounds.min.y);
    const danger = Math.max(0, Math.min(1, (WARN_Y - highest) / (WARN_Y - LINE_Y)));
    if (danger > 0) {
      const grad = ctx.createLinearGradient(0, 0, 0, WARN_Y + 40);
      grad.addColorStop(0, `rgba(230,57,70,${0.35 * danger})`);
      grad.addColorStop(1, 'rgba(230,57,70,0)');
      ctx.fillStyle = grad;
      ctx.fillRect(WALL, 0, W - WALL * 2, WARN_Y + 40);
    }

    ctx.fillStyle = '#c79a63';
    ctx.fillRect(0, 0, WALL, H);
    ctx.fillRect(W - WALL, 0, WALL, H);
    ctx.fillRect(0, H - WALL, W, WALL);

    // デッドライン（超えているピースがあると赤く点滅）
    const over = [...pieces].some(p => p.overSince !== null);
    ctx.save();
    ctx.setLineDash([8, 6]);
    ctx.lineWidth = over ? 3 : 2;
    ctx.strokeStyle = over && Math.floor(now / 200) % 2 ? '#e63946' : 'rgba(230,57,70,.5)';
    ctx.beginPath();
    ctx.moveTo(WALL, LINE_Y);
    ctx.lineTo(W - WALL, LINE_Y);
    ctx.stroke();
    ctx.restore();

    // 構えているピースとガイド線
    if (state === 'playing') {
      const x = clampAim(aimX);
      ctx.save();
      ctx.strokeStyle = 'rgba(59,42,26,.18)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      const hy0 = holdY(current);
      ctx.moveTo(x, hy0);
      ctx.lineTo(x, H - WALL);
      ctx.stroke();
      ctx.restore();
      const [hx, hy] = heldSquash();
      drawPiece(ctx, current, x, hy0, 0, canDrop(now) ? 1 : 0.4, 1, hx, hy);
    }

    effects = effects.filter(f => now - f.born < f.life);
    drawEffects(now, true); // ブロックの後ろに出す光

    // ピース（ラインを超えているものは小刻みに揺らす）
    const badges = []; // 段階の数字は、重なったピースに隠れないよう最後にまとめて描く
    for (const p of pieces) {
      if (p.morph) drawMorphing(p, now); // 変身中は数字を出さない
      else {
        drawBody(ctx, p, now, 1, badges);
        // 完成の瞬間の白ピカッ（短く・弱めにして、新しい顔がすぐ見えるように）
        const ft = (now - (p.flashAt || -Infinity)) / 220;
        if (ft >= 0 && ft < 1) {
          tint(layerBox(p.position.x, p.position.y, p.mesh.R * 1.5), lg => drawBody(lg, p, now, 1, false, true), '#fff', (1 - ft) * 0.55);
        }
      }
    }
    for (const b of badges) drawBadge(ctx, ...b);

    if (state === 'playing') drawOverCountdown(now);
    if (state === 'over' && culprit) drawCulprit(now);

    // お邪魔の予告（降ってくる場所に「！」を点滅させる）
    if (ojamaWarn && state === 'playing' && Math.floor(now / 150) % 2) {
      ctx.save();
      ctx.fillStyle = '#e63946';
      ctx.beginPath();
      ctx.arc(ojamaWarn.x, DROP_Y - 20, 16, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.font = '900 22px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('！', ojamaWarn.x, DROP_Y - 19);
      ctx.restore();
    }

    // 演出
    drawEffects(now, false);

    // 段階6合体の白い光
    if (now < flashUntil) {
      ctx.fillStyle = `rgba(255,255,255,${(flashUntil - now) / 500})`;
      ctx.fillRect(0, 0, W, H);
    }

    // はじめての人向けのヒント（最初の1回だけ）
    if (hintShown && state === 'playing') {
      ctx.save();
      ctx.fillStyle = '#3b2a1a';
      const bw = 260, bh = 88, bx = (W - bw) / 2, by = 250 + Math.sin(now / 300) * 4; // ふわふわ動かして目立たせる
      ctx.beginPath();
      ctx.roundRect ? ctx.roundRect(bx, by, bw, bh, 16) : ctx.rect(bx, by, bw, bh);
      ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.textAlign = 'center';
      ctx.font = '800 17px system-ui, sans-serif';
      ctx.fillText('👆 指で左右に動かして', W / 2, by + 27);
      ctx.fillText('はなすと落ちるよ', W / 2, by + 50);
      ctx.fillText('はじくと飛ばせるよ', W / 2, by + 73);
      ctx.restore();
    }

    // ネクスト（ヘッダーの小さいキャンバスに描く）
    nextCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    nextCtx.clearRect(0, 0, 36, 36);
    nextCtx.translate(18, 18);
    const nsh = shapeFor(next.img, next.stage);
    const nk = 16 / (nsh ? nsh.ext : sizeOf(next.stage));
    nextCtx.scale(nk, nk);
    drawPiece(nextCtx, next, 0, 0);
  }

  // ---- ループ（固定ステップで物理を進める） ----
  const STEP = 1000 / 60;
  let lastFrame = performance.now(), acc = 0, rafId = null;
  function loop(now) {
    if (state === 'playing') {
      acc += Math.min(now - lastFrame, 100);
      while (acc >= STEP) {
        for (const p of pieces) if (p.touch) p.touch.clear();
        Engine.update(engine, STEP);
        simTime += STEP;
        updateMorphs();
        updateJelly();
        updateHeldJelly(clampAim(aimX));
        processMerges(now);
        if (state === 'playing') updateOjama();
        acc -= STEP;
        if (state !== 'playing') { acc = 0; break; }
      }
      if (state === 'playing') checkGameOver();
    } else {
      acc = 0;
    }
    lastFrame = now;
    if (!(state === 'boss' && now >= flashUntil)) draw(now); // ボス戦の画面に隠れている間は描かない
    rafId = requestAnimationFrame(loop);
  }

  function start(imgs) {
    session++;
    images = imgs;
    sprites = new Map();
    plainSprites = new Map();
    buildLegend();
    resize();
    reset();
    lastFrame = performance.now();
    if (rafId === null) rafId = requestAnimationFrame(loop);
  }

  function stop() {
    session++;
    state = 'stopped';
    if (rafId !== null) cancelAnimationFrame(rafId);
    rafId = null;
    sprites = new Map();
    plainSprites = new Map();
    gameoverEl.classList.remove('show');
  }

  const api = {
    start,
    stop,
    onBoss: null, // ({face}) => Promise。解決したらパズルに戻る
    get jelly() { return jellyMode; },
    get mode() { return viewMode; },
    set mode(m) {
      if (m !== 'easy' && m !== 'normal') return;
      viewMode = m;
      localStorage.setItem('gattai-mode', m);
      sprites = new Map();
      plainSprites = new Map(); // ふちどりの色が変わるので描き直す
    },
    set jelly(m) {
      if (!(m in JELLY_LEVELS)) return;
      jellyMode = m;
      localStorage.setItem('gattai-jelly', m);
    },
    hasProgress: () => state !== 'stopped' && state !== 'over' && pieces && pieces.size > 0,
  };

  // テスト用フック
  window.__gattai = {
    get state() { return state; },
    get score() { return score; },
    get scoreLog() { return scoreLog.slice(); },
    get simTime() { return simTime; },
    get pieces() { return [...pieces].map(p => ({ stage: p.stage, ojama: p.ojama, x: p.position.x, y: p.position.y, photo: !!p.img, verts: p.vertices.length, angle: p.angle, jelly: p.mesh.size, meshOn: p.mesh.active, over: p.overSince !== null, top: p.bounds.min.y })); },
    spawn: (stage, x, y) => createPiece(makeSpec(stage), x, y),
    spawnOjama: (level, x, y) => createPiece(makeOjamaSpec(level), x, y),
    ojamaSoon: () => { nextOjamaAt = simTime; },
    spawnStats: (n) => { const c = [0, 0, 0, 0, 0, 0]; for (let i = 0; i < n; i++) c[randomSpawn().stage - 1]++; return c; },
    setCurrent: (stage) => { current = makeSpec(stage); },
    get held() { return held.jelly; },
    gameOver: () => state === 'playing' && gameOver(),
    get current() { return current.stage; },
    aim: (x) => { aimX = x; },
    drop: () => drop(),
  };

  return api;
})();
