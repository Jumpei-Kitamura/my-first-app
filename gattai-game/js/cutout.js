// 写真の自動切り抜き（AIは端末内で動かす。写真は外部に送らない）
//   kind = 'face'  … 人: 顔を見つけて、髪型・耳まで含めた頭の形で切り抜く（髪のAIが使えなければ顔の輪郭）
//   kind = 'whole' … 動物: 背景を消して、動物の全体を切り抜く
// 結果: { cut: PNG Blob（背景が透明）, hull: [[x, y], ...]（cut 画像のピクセル座標。当たり判定用の凸多角形） }
window.Cutout = (() => {
  const BASE = new URL('vendor/mediapipe/', document.baseURI).href;
  const TOUCH_BASE = new URL('vendor/mediapipe-touch/', document.baseURI).href;
  const OUT_MAX = 320;      // 切り抜き画像の長辺
  const MAX_VERTS = 16;     // 当たり判定の頂点数の上限
  const ANIMALS = ['bird', 'cat', 'cow', 'dog', 'horse', 'sheep'];

  class CutoutError extends Error {}

  // ---- モデルの読み込み（必要になったときに1回だけ） ----
  let visionPromise = null, facePromise = null, segPromise = null, hairPromise = null, touchPromise = null;
  function vision() {
    if (!visionPromise) {
      visionPromise = (async () => {
        const mp = await import(BASE + 'vision_bundle.mjs');
        const fileset = await mp.FilesetResolver.forVisionTasks(BASE + 'wasm');
        return { mp, fileset };
      })().catch((err) => { visionPromise = null; throw err; });
    }
    return visionPromise;
  }
  function faceModel() {
    if (!facePromise) {
      facePromise = vision().then(({ mp, fileset }) => mp.FaceLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: BASE + 'models/face_landmarker.task', delegate: 'CPU' },
        runningMode: 'IMAGE',
        numFaces: 4,
      })).catch((err) => { facePromise = null; throw err; });
    }
    return facePromise;
  }
  function segModel() {
    if (!segPromise) {
      segPromise = vision().then(({ mp, fileset }) => mp.ImageSegmenter.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: BASE + 'models/deeplab_v3.tflite', delegate: 'CPU' },
        runningMode: 'IMAGE',
        outputCategoryMask: false,
        outputConfidenceMasks: true,
      })).catch((err) => { segPromise = null; throw err; });
    }
    return segPromise;
  }
  // 指定した点にある物を切り抜くAI（動物の近くからの写真でも、まわりを残さずに切れる）
  function touchModel() {
    // magic_touch は新しい MediaPipe では使えないので、これだけ 0.10.35 を別に読み込む（vendor/mediapipe-touch）
    if (!touchPromise) {
      touchPromise = (async () => {
        const mp = await import(TOUCH_BASE + 'vision_bundle.mjs');
        const fileset = await mp.FilesetResolver.forVisionTasks(TOUCH_BASE + 'wasm');
        return { mp, fileset };
      })().then(({ mp, fileset }) => mp.InteractiveSegmenter.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: TOUCH_BASE + 'models/magic_touch.tflite', delegate: 'CPU' },
        outputCategoryMask: false,
        outputConfidenceMasks: true,
      })).catch((err) => { touchPromise = null; throw err; });
    }
    return touchPromise;
  }
  // 髪・顔の肌・体の肌・服などを見分けるAI（頭の形を出すのに使う）
  // カテゴリ: 0 背景 / 1 髪 / 2 体の肌 / 3 顔の肌 / 4 服 / 5 その他（めがね・帽子など）
  function hairModel() {
    if (!hairPromise) {
      hairPromise = vision().then(({ mp, fileset }) => mp.ImageSegmenter.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: BASE + 'models/selfie_multiclass_256x256.tflite', delegate: 'CPU' },
        runningMode: 'IMAGE',
        outputCategoryMask: false,
        outputConfidenceMasks: true,
      })).catch((err) => { hairPromise = null; throw err; });
    }
    return hairPromise;
  }
  // 先に読み込んでおく（登録画面を開いたとき用）。失敗しても本番で再挑戦する
  const warmUp = kind => (kind === 'whole' ? Promise.all([segModel(), touchModel()]) : Promise.all([faceModel(), hairModel()])).catch(() => {});

  // ---- 図形の計算 ----
  function convexHull(points) {
    const p = points.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    if (p.length < 3) return p;
    const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const lower = [], upper = [];
    for (const q of p) {
      while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop();
      lower.push(q);
    }
    for (let i = p.length - 1; i >= 0; i--) {
      const q = p[i];
      while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop();
      upper.push(q);
    }
    return lower.slice(0, -1).concat(upper.slice(0, -1));
  }
  // 面積への影響が小さい頂点から削って、頂点数を減らす
  function simplify(hull, max) {
    const h = hull.slice();
    const area = (a, b, c) => Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
    while (h.length > max) {
      let best = 0, bestA = Infinity;
      for (let i = 0; i < h.length; i++) {
        const a = area(h[(i - 1 + h.length) % h.length], h[i], h[(i + 1) % h.length]);
        if (a < bestA) { bestA = a; best = i; }
      }
      h.splice(best, 1);
    }
    return h;
  }
  const polyArea = pts => Math.abs(pts.reduce((s, p, i) => {
    const q = pts[(i + 1) % pts.length];
    return s + p[0] * q[1] - q[0] * p[1];
  }, 0)) / 2;

  // ---- 画像の準備 ----
  async function toCanvas(blob) {
    const bmp = await createImageBitmap(blob);
    const c = document.createElement('canvas');
    c.width = bmp.width; c.height = bmp.height;
    c.getContext('2d').drawImage(bmp, 0, 0);
    if (bmp.close) bmp.close();
    return c;
  }
  function outCanvas(bw, bh) {
    const k = Math.min(1, OUT_MAX / Math.max(bw, bh));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(bw * k));
    c.height = Math.max(1, Math.round(bh * k));
    return { c, k };
  }
  const toPng = c => new Promise((resolve, reject) =>
    c.toBlob(b => (b ? resolve(b) : reject(new Error('画像の変換に失敗しました'))), 'image/png'));

  // ---- 人: 頭の形（髪・耳ふくむ）で切り抜く ----
  async function cutFace(src) {
    const loop = await findFace(src);
    let hair = null;
    try { hair = await hairModel(); } catch (_) { /* 髪のAIが読めなければ顔の輪郭で切る */ }
    if (!hair) return cutOval(src, loop);

    let mw = 0, mh = 0, alpha = null;
    const xs = loop.map(p => p[0]), ys = loop.map(p => p[1]);
    hair.segment(src, (res) => {
      const masks = res.confidenceMasks || [];
      if (masks.length < 6) return;
      mw = masks[0].width; mh = masks[0].height;
      const sx = mw / src.width, sy = mh / src.height;
      // 顔のまわりだけを見る（ほかの人の髪や、首から下を拾わない）
      const fx0 = Math.min(...xs) * sx, fx1 = Math.max(...xs) * sx;
      const fy0 = Math.min(...ys) * sy, fy1 = Math.max(...ys) * sy;
      const fh = fy1 - fy0;
      const chin = fy1 + fh * 0.08;     // 顔の肌・めがね等はあごまで
      const hairBottom = fy1 + fh * 0.8; // 長い髪はあごの下まで入れる
      const hairM = masks[1].getAsFloat32Array();
      const faceM = masks[3].getAsFloat32Array();
      const otherM = masks[5].getAsFloat32Array();
      const bgM = masks[0].getAsFloat32Array();
      const region = headRegion(p => 1 - bgM[p], mw, fx0, fx1, fy0, fy1);
      alpha = new Float32Array(mw * mh);
      for (let y = 0; y < mh; y++) {
        for (let x = 0; x < mw; x++) {
          const w = region(x, y);
          if (!w) continue;
          const p = y * mw + x;
          let a = 0;
          if (y <= hairBottom) a += hairM[p];
          if (y <= chin) a += faceM[p] + otherM[p];
          alpha[p] = a * w;
        }
      }
    });
    if (!alpha) return cutOval(src, loop);

    // 顔の輪郭の内側は必ず入れる（ひげ・影・めがねで穴があかないように）
    const oc = document.createElement('canvas');
    oc.width = mw; oc.height = mh;
    const og = oc.getContext('2d');
    og.beginPath();
    loop.forEach(([x, y], i) => (i ? og.lineTo : og.moveTo).call(og, x * mw / src.width, y * mh / src.height));
    og.fill();
    const od = og.getImageData(0, 0, mw, mh).data;
    for (let p = 0; p < alpha.length; p++) alpha[p] = Math.max(alpha[p], od[p * 4 + 3] / 255);
    oc.width = oc.height = 0;

    // 顔の中心を含むかたまりだけを残す
    const cx = xs.reduce((a, b) => a + b, 0) / xs.length, cy = ys.reduce((a, b) => a + b, 0) / ys.length;
    const seed = Math.round(cy * mh / src.height) * mw + Math.round(cx * mw / src.width);
    // 髪は少し自信がなくても入れ、まわりを顔の幅の約7%広げて切る（髪の先やまわりも少し残す）
    // その前に、顔の幅の約10%より細い出っぱり（髪とまちがえた背景のかけらなど）を取りのぞく
    const faceW = (Math.max(...xs) - Math.min(...xs)) * mw / src.width;
    return cutByAlpha(src, alpha, mw, mh, seed, 'うまく切り抜けませんでした', 0.005,
      { thr: 0.35, grow: Math.max(3, faceW * 0.07), open: Math.max(2, faceW * 0.05) });
  }

  // 顔のまわりの、頭として見てよい範囲（マスクの画素）。(x, y) → 0〜1 の重みを返す関数
  //   - 横は顔の両はしから顔の幅の 0.9 倍まで（長い髪のため）。下の限りは呼ぶ側で決める
  //   - 顔の中心より上は、頭の形のだ円の中だけ（外側 8% で、だんだん消す）。頭の上の暗い背景を髪と
  //     まちがえても、頭から角のように飛び出して残らないように。だ円の横は顔の両はしから顔の幅の半分まで、
  //     高さは顔のまん中で測った頭のてっぺんまで。下の広い範囲へは、顔の高さの 30% でなだらかにつなぐ
  function headRegion(conf, mw, fx0, fx1, fy0, fy1) {
    const fw = fx1 - fx0, fh = fy1 - fy0;
    const left = fx0 - fw * 0.9, right = fx1 + fw * 0.9;
    const dcx = (fx0 + fx1) / 2, dcy = (fy0 + fy1) / 2;
    const dax = fw, wide = dcx - left, widen = fh * 0.3;
    const day = fh * 0.5 + hairRise(conf, mw, dcx, fy0, fw, fh) + fh * 0.05;
    const FADE = 0.08;
    return (x, y) => {
      if (x < left || x > right) return 0;
      if (y >= dcy + widen) return 1;
      const ax = y < dcy ? dax : dax + (wide - dax) * ((y - dcy) / widen);
      const e = Math.hypot((x - dcx) / ax, y < dcy ? (y - dcy) / day : 0);
      return e <= 1 ? 1 : Math.max(0, 1 - (e - 1) / FADE);
    };
  }

  // 顔の上の端から、頭のてっぺん（髪・頭の肌・帽子）までの高さ（マスクの画素）。conf は「背景でない」らしさ。
  // 顔のまん中の帯（顔の幅の 40%）を上へたどり、頭らしさが続くところまでを数える（雑音で1〜2行とぎれても続ける）。
  // 横の出っぱりにはつられない。顔の高さの 15%〜60% におさめ、測れなければ 45% にする
  function hairRise(conf, mw, dcx, fy0, fw, fh) {
    const bx0 = Math.max(0, Math.round(dcx - fw * 0.2)), bx1 = Math.min(mw - 1, Math.round(dcx + fw * 0.2));
    const lo = fh * 0.15, hi = fh * 0.6, gapMax = Math.max(1, Math.round(fh * 0.02));
    const isHead = y => {
      let s = 0;
      for (let x = bx0; x <= bx1; x++) s += conf(y * mw + x);
      return s / (bx1 - bx0 + 1) >= 0.5;
    };
    let top = -1, gap = 0;
    for (let y = Math.floor(fy0) - 1; y >= 0 && fy0 - y <= hi; y--) {
      if (isHead(y)) { top = y; gap = 0; } else if (top >= 0 && ++gap > gapMax) break;
      else if (top < 0 && fy0 - y > fh * 0.3) break; // 顔の上の端のすぐ上に頭がない
    }
    return top < 0 ? fh * 0.45 : Math.min(hi, Math.max(lo, fy0 - top));
  }

  // 顔を見つけて、いちばん大きい顔の輪郭（元画像の座標）を返す
  async function findFace(src) {
    const model = await faceModel();
    const { mp } = await vision();
    const res = model.detect(src);
    const faces = res.faceLandmarks || [];
    if (!faces.length) throw new CutoutError('顔が見つかりませんでした');

    // 顔の輪郭（36点）を順番につなぐ
    const conn = mp.FaceLandmarker.FACE_LANDMARKS_FACE_OVAL;
    const nextOf = new Map(conn.map(c => [c.start, c.end]));
    const W = src.width, H = src.height;
    let best = null;
    for (const lm of faces) {
      const loop = [];
      let i = conn[0].start;
      for (let n = 0; n < conn.length && i !== undefined; n++) {
        loop.push([lm[i].x * W, lm[i].y * H]);
        i = nextOf.get(i);
        if (i === conn[0].start) break;
      }
      const a = polyArea(loop);
      if (!best || a > best.area) best = { loop, area: a };
    }
    if (best.area < W * H * 0.01) throw new CutoutError('顔が小さすぎました');
    return best.loop;
  }

  // 顔の輪郭で切り抜く（髪のAIが使えないとき）
  function cutOval(src, loop) {
    const W = src.width, H = src.height;
    const best = { loop };
    // 輪郭は額の途中までなので、中心から少し広げ、上（おでこ側）は多めに広げる
    const cx = best.loop.reduce((s, p) => s + p[0], 0) / best.loop.length;
    const cy = best.loop.reduce((s, p) => s + p[1], 0) / best.loop.length;
    const poly = best.loop.map(([x, y]) => [cx + (x - cx) * 1.06, cy + (y - cy) * (y < cy ? 1.14 : 1.04)]);

    const xs = poly.map(p => p[0]), ys = poly.map(p => p[1]);
    const x0 = Math.max(0, Math.min(...xs)), y0 = Math.max(0, Math.min(...ys));
    const x1 = Math.min(W, Math.max(...xs)), y1 = Math.min(H, Math.max(...ys));
    const { c, k } = outCanvas(x1 - x0, y1 - y0);
    const local = poly.map(([x, y]) => [(x - x0) * k, (y - y0) * k]);
    const g = c.getContext('2d');
    // 角が出ないよう、辺の中点を通る曲線でなめらかにつなぐ
    g.beginPath();
    const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const n = local.length;
    let m = mid(local[n - 1], local[0]);
    g.moveTo(m[0], m[1]);
    for (let j = 0; j < n; j++) {
      m = mid(local[j], local[(j + 1) % n]);
      g.quadraticCurveTo(local[j][0], local[j][1], m[0], m[1]);
    }
    g.closePath();
    g.clip();
    g.drawImage(src, x0, y0, x1 - x0, y1 - y0, 0, 0, c.width, c.height);
    const hull = simplify(convexHull(local), MAX_VERTS);
    return { canvas: c, hull };
  }

  // ---- 動物: 背景を消して全体を切り抜く ----
  async function cutWhole(src) {
    const model = await segModel();
    const labels = model.getLabels();
    const idx = ANIMALS.map(a => labels.indexOf(a)).filter(i => i >= 0);
    let mw = 0, mh = 0, alpha = null;
    model.segment(src, (res) => {
      // マスクはこのコールバックの中でだけ使える
      const masks = res.confidenceMasks || [];
      if (!masks.length) return;
      mw = masks[0].width; mh = masks[0].height;
      alpha = new Float32Array(mw * mh);
      for (const i of idx) {
        if (!masks[i]) continue;
        const f = masks[i].getAsFloat32Array();
        for (let p = 0; p < f.length; p++) alpha[p] += f[p];
      }
    });
    if (!alpha) throw new CutoutError('動物が見つかりませんでした');

    // 動物らしさがいちばん高いあたりの真ん中を「ここにいる」点にして、くわしいAIでその物だけを切り抜く。
    // 動物用のAIは粗く、近くから撮ると背景や服まで動物とみなしてしまうため（このAIは位置を探すのにだけ使う）
    let max = 0;
    for (let p = 0; p < alpha.length; p++) if (alpha[p] > max) max = alpha[p];
    if (max >= 0.5) {
      let sx = 0, sy = 0, n = 0;
      for (let p = 0; p < alpha.length; p++) {
        if (alpha[p] < max * 0.9) continue;
        sx += p % mw; sy += (p / mw) | 0; n++;
      }
      const kx = (sx / n + 0.5) / mw, ky = (sy / n + 0.5) / mh;
      try {
        return await cutTouch(src, kx, ky);
      } catch (err) {
        if (!(err instanceof CutoutError)) console.warn('くわしい切り抜きに失敗したので、粗い切り抜きを使います', err);
      }
    }
    return cutByAlpha(src, alpha, mw, mh, -1, '動物が見つかりませんでした');
  }

  // 点（kx, ky は 0〜1）にある物を切り抜く
  async function cutTouch(src, kx, ky) {
    const model = await touchModel();
    let mw = 0, mh = 0, alpha = null;
    model.segment(src, { keypoint: { x: kx, y: ky } }, (res) => {
      const masks = res.confidenceMasks || [];
      if (!masks.length) return;
      const m = masks[masks.length - 1]; // 物のほう（2枚あるときは[0]が背景）
      mw = m.width; mh = m.height;
      alpha = new Float32Array(m.getAsFloat32Array());
    });
    if (!alpha) throw new CutoutError('動物が見つかりませんでした');
    const seed = Math.min(mh - 1, Math.floor(ky * mh)) * mw + Math.min(mw - 1, Math.floor(kx * mw));
    return cutByAlpha(src, alpha, mw, mh, alpha[seed] >= 0.5 ? seed : -1, '動物が見つかりませんでした', 0.03);
  }

  // 確からしさのマスク（alpha、mw×mh）から切り抜く。seed >= 0 ならその点を含むかたまり、-1 ならいちばん大きいかたまりを使う
  // opts.thr: かたまりとみなす確からしさ / opts.grow: まわりを何画素（マスクの画素）広げて切るか
  // opts.open: これの2倍より細い出っぱりを取りのぞく（マスクの画素）
  function cutByAlpha(src, alpha, mw, mh, seed, notFoundMsg, minFrac = 0.03, opts = {}) {
    const thr = opts.thr || 0.5, grow = opts.grow || 0;
    // いちばん大きいかたまり（4近傍）だけを残す
    const comp = new Int32Array(mw * mh).fill(-1);
    let bestId = -1, bestSize = 0;
    const stack = [];
    for (let s = 0, id = 0; s < alpha.length; s++) {
      if (alpha[s] < thr || comp[s] !== -1) continue;
      let size = 0;
      comp[s] = id; stack.push(s);
      while (stack.length) {
        const p = stack.pop(); size++;
        const x = p % mw, y = (p / mw) | 0;
        for (const q of [x > 0 ? p - 1 : -1, x < mw - 1 ? p + 1 : -1, y > 0 ? p - mw : -1, y < mh - 1 ? p + mw : -1]) {
          if (q >= 0 && comp[q] === -1 && alpha[q] >= thr) { comp[q] = id; stack.push(q); }
        }
      }
      if (seed >= 0 ? comp[seed] === id : size > bestSize) { bestSize = size; bestId = id; }
      id++;
    }
    if (bestId < 0 || bestSize < mw * mh * minFrac) throw new CutoutError(notFoundMsg);
    if (opts.open > 0) openComp(comp, bestId, mw, mh, opts.open, seed);
    if (grow > 0) return cutGrown(src, comp, bestId, mw, mh, grow);

    // かたまりの範囲と、その外周の点（凸包の材料）
    let x0 = mw, y0 = mh, x1 = 0, y1 = 0;
    const edge = [];
    for (let p = 0; p < comp.length; p++) {
      if (comp[p] !== bestId) continue;
      const x = p % mw, y = (p / mw) | 0;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      if (x === 0 || y === 0 || x === mw - 1 || y === mh - 1 ||
          comp[p - 1] !== bestId || comp[p + 1] !== bestId || comp[p - mw] !== bestId || comp[p + mw] !== bestId) {
        edge.push([x + 0.5, y + 0.5]);
      }
    }

    // マスク画像（ふちがなめらかになるよう、確からしさをそのまま透明度に使う。かたまりの外は消す）
    const near = new Uint8Array(mw * mh); // かたまりから2px以内
    for (let p = 0; p < comp.length; p++) {
      if (comp[p] !== bestId) continue;
      const x = p % mw, y = (p / mw) | 0;
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
        const xx = x + dx, yy = y + dy;
        if (xx >= 0 && yy >= 0 && xx < mw && yy < mh) near[yy * mw + xx] = 1;
      }
    }
    const mc = document.createElement('canvas');
    mc.width = mw; mc.height = mh;
    const mg = mc.getContext('2d');
    const id = mg.createImageData(mw, mh);
    for (let p = 0; p < alpha.length; p++) {
      id.data[p * 4 + 3] = near[p] ? Math.min(255, Math.round(Math.min(1, alpha[p] * 1.4) * 255)) : 0;
    }
    mg.putImageData(id, 0, 0);

    // 元画像の座標に直して切り出す（少し余白をとる）
    const sx = src.width / mw, sy = src.height / mh;
    const pad = 2;
    const bx0 = Math.max(0, x0 - pad), by0 = Math.max(0, y0 - pad);
    const bx1 = Math.min(mw, x1 + 1 + pad), by1 = Math.min(mh, y1 + 1 + pad);
    const { c, k } = outCanvas((bx1 - bx0) * sx, (by1 - by0) * sy);
    const g = c.getContext('2d');
    g.drawImage(src, bx0 * sx, by0 * sy, (bx1 - bx0) * sx, (by1 - by0) * sy, 0, 0, c.width, c.height);
    g.globalCompositeOperation = 'destination-in';
    g.imageSmoothingQuality = 'high';
    g.drawImage(mc, bx0, by0, bx1 - bx0, by1 - by0, 0, 0, c.width, c.height);
    mc.width = mc.height = 0;

    const local = edge.map(([x, y]) => [(x - bx0) * sx * k, (y - by0) * sy * k]);
    const hull = simplify(convexHull(local), MAX_VERTS);
    return { canvas: c, hull };
  }

  // かたまりから、幅が 2r より細い出っぱり（細いすじでつながった背景のかけら・角）を取りのぞく。
  // いったん r 画素けずって、seed を含む（なければいちばん大きい）かたまりだけを残し、r 画素もどす
  function openComp(comp, id, mw, mh, r, seed) {
    const dOut = distanceTo(p => comp[p] !== id, mw, mh);
    const core = new Int32Array(mw * mh).fill(-1);
    let keepId = -1, keepSize = 0;
    const stack = [];
    for (let s = 0, cid = 0; s < core.length; s++) {
      if (dOut[s] <= r || core[s] !== -1) continue;
      let size = 0;
      core[s] = cid; stack.push(s);
      while (stack.length) {
        const p = stack.pop(); size++;
        const x = p % mw, y = (p / mw) | 0;
        for (const q of [x > 0 ? p - 1 : -1, x < mw - 1 ? p + 1 : -1, y > 0 ? p - mw : -1, y < mh - 1 ? p + mw : -1]) {
          if (q >= 0 && core[q] === -1 && dOut[q] > r) { core[q] = cid; stack.push(q); }
        }
      }
      if (seed >= 0 && core[seed] === cid) { keepId = cid; keepSize = Infinity; }
      else if (size > keepSize) { keepId = cid; keepSize = size; }
      cid++;
    }
    if (keepId < 0) return; // 全体が細すぎるときは、そのまま使う
    const dIn = distanceTo(p => core[p] === keepId, mw, mh);
    for (let p = 0; p < comp.length; p++) if (comp[p] === id && dIn[p] > r + 0.5) comp[p] = -1;
  }

  // かたまりのまわりを grow 画素ぶん広げて切り抜く（髪の先や、まわりの少しの背景まで入れる）
  // 外側の feather 画素はだんだん透明にして、境目をやわらかくする
  function cutGrown(src, comp, id, mw, mh, grow) {
    const feather = Math.max(2, grow * 0.35);
    const far = grow + feather;
    const dist = distanceTo(p => comp[p] === id, mw, mh);
    // 広げた範囲・外周の点・透明度
    return cutWithin(src, dist, mw, mh, grow, feather, far);
  }

  // inside(p) が true の画素までの距離（2回なぞる近似。斜めは √2）。true の画素は 0
  function distanceTo(inside, mw, mh) {
    const dist = new Float32Array(mw * mh);
    for (let p = 0; p < dist.length; p++) dist[p] = inside(p) ? 0 : 1e9;
    const D2 = Math.SQRT2;
    for (let y = 0; y < mh; y++) for (let x = 0; x < mw; x++) {
      const p = y * mw + x;
      let d = dist[p];
      if (d === 0) continue;
      if (x > 0) d = Math.min(d, dist[p - 1] + 1);
      if (y > 0) {
        d = Math.min(d, dist[p - mw] + 1);
        if (x > 0) d = Math.min(d, dist[p - mw - 1] + D2);
        if (x < mw - 1) d = Math.min(d, dist[p - mw + 1] + D2);
      }
      dist[p] = d;
    }
    for (let y = mh - 1; y >= 0; y--) for (let x = mw - 1; x >= 0; x--) {
      const p = y * mw + x;
      let d = dist[p];
      if (d === 0) continue;
      if (x < mw - 1) d = Math.min(d, dist[p + 1] + 1);
      if (y < mh - 1) {
        d = Math.min(d, dist[p + mw] + 1);
        if (x < mw - 1) d = Math.min(d, dist[p + mw + 1] + D2);
        if (x > 0) d = Math.min(d, dist[p + mw - 1] + D2);
      }
      dist[p] = d;
    }
    return dist;
  }

  // かたまりからの距離 dist をもとに、grow まではくっきり、その外の feather はだんだん透明にして切り抜く
  function cutWithin(src, dist, mw, mh, grow, feather, far) {
    const mc = document.createElement('canvas');
    mc.width = mw; mc.height = mh;
    const mg = mc.getContext('2d');
    const img = mg.createImageData(mw, mh);
    let x0 = mw, y0 = mh, x1 = 0, y1 = 0;
    const edge = [];
    const solid = grow + feather * 0.5; // 当たり判定はふわっと消える途中まで
    for (let y = 0; y < mh; y++) for (let x = 0; x < mw; x++) {
      const p = y * mw + x, d = dist[p];
      if (d > far) continue;
      img.data[p * 4 + 3] = d <= grow ? 255 : Math.round(255 * (1 - (d - grow) / feather));
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      if (d <= solid && (x === 0 || y === 0 || x === mw - 1 || y === mh - 1 ||
          dist[p - 1] > solid || dist[p + 1] > solid || dist[p - mw] > solid || dist[p + mw] > solid)) {
        edge.push([x + 0.5, y + 0.5]);
      }
    }
    mg.putImageData(img, 0, 0);
    const sx = src.width / mw, sy = src.height / mh;
    const bx0 = x0, by0 = y0, bx1 = x1 + 1, by1 = y1 + 1;
    const { c, k } = outCanvas((bx1 - bx0) * sx, (by1 - by0) * sy);
    const g = c.getContext('2d');
    g.drawImage(src, bx0 * sx, by0 * sy, (bx1 - bx0) * sx, (by1 - by0) * sy, 0, 0, c.width, c.height);
    g.globalCompositeOperation = 'destination-in';
    g.imageSmoothingQuality = 'high';
    g.drawImage(mc, bx0, by0, bx1 - bx0, by1 - by0, 0, 0, c.width, c.height);
    mc.width = mc.height = 0;
    const local = edge.map(([x, y]) => [(x - bx0) * sx * k, (y - by0) * sy * k]);
    const hull = simplify(convexHull(local), MAX_VERTS);
    return { canvas: c, hull };
  }

  // 本体。見つからなければ CutoutError を投げる
  async function process(blob, kind) {
    const src = await toCanvas(blob);
    try {
      const { canvas, hull } = await (kind === 'whole' ? cutWhole(src) : cutFace(src));
      if (hull.length < 3) throw new CutoutError('うまく切り抜けませんでした');
      const cut = await toPng(canvas);
      canvas.width = canvas.height = 0;
      return { cut, hull: hull.map(([x, y]) => [Math.round(x * 10) / 10, Math.round(y * 10) / 10]) };
    } finally {
      src.width = src.height = 0;
    }
  }

  return { process, warmUp, CutoutError };
})();
