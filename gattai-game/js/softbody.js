// ぷるぷる（案B: メッシュ変形）
// ピースの絵を「中心＋放射状の網目」に分けて、網目の点を1つずつばねで動かす。
//   - 急に止まる・ぶつかると、ぶつかった側と反対側が遅れて動き、横にふくらむ
//   - 何かに触れている所は、へこんで平らになる（下のピースに乗ると底がつぶれる）
//   - 合体の衝撃で、近くのピースは衝撃側がへこむ
// 当たり判定（物理の形）は変えない。見た目だけ。
window.SoftBody = (() => {
  // 網目は「中心＋外周12点」の扇形だけにする（三角形12枚）。スマホでも軽く描けるように
  const S = 12;                 // 放射の本数
  const RINGS = [1];            // 網目の輪（中心からの割合）
  const NV = 1 + S * RINGS.length;
  const COS = [], SIN = [];
  for (let s = 0; s < S; s++) { COS.push(Math.cos((s / S) * Math.PI * 2)); SIN.push(Math.sin((s / S) * Math.PI * 2)); }
  const idx = (j, s) => 1 + j * S + ((s + S) % S);
  const QUIET = 0.25;           // これより小さい揺れなら普通の描き方にする（軽くするため）

  // R: 絵がすべて収まる半径（網目の外周）。src: スプライトの位置と大きさ（中心からの論理座標）
  function attach(body, R) {
    body.mesh = {
      R, o: new Float32Array(NV * 2), v: new Float32Array(NV * 2), contacts: [], active: false, size: 0,
      last: new Float32Array(NV * 2), // 前のフレームで描いた形（ほぼ止まっているか見る）
      cache: null,                    // ほぼ止まっているときに使い回す、ゆがめ済みの絵
    };
  }

  // 触れている点（ワールド座標）と、めり込みの深さを記録する。物理を1ステップ進めるたびに集めなおす
  function addContact(body, x, y, depth) {
    const m = body.mesh;
    if (!m || m.contacts.length >= 6) return;
    const dx = x - body.position.x, dy = y - body.position.y;
    const d = Math.hypot(dx, dy);
    if (d < 1e-3) return;
    m.contacts.push({ nx: dx / d, ny: dy / d, depth });
  }

  // 1ステップ分動かす。ax, ay: この1ステップでの速度の変化（加速度）
  function step(body, ax, ay, power) {
    const m = body.mesh;
    if (!m) return;
    const contacts = m.contacts;
    m.contacts = [];
    if (!power) {
      if (m.active) { m.o.fill(0); m.v.fill(0); m.active = false; m.size = 0; }
      return;
    }
    const { o, v, R } = m;
    const st = Math.min(body.stage, 6);                // 段階6より大きいお邪魔は段階6と同じ揺れ方
    const soft = 1.3 - st * 0.1;               // 小さい段階ほどよく揺れる（大きくても十分揺れる）
    const K = 0.1 + (6 - st) * 0.012;          // 小さい段階ほど速く揺れる
    const D = 0.065 / Math.sqrt(power);                 // 強いほど長く揺れる
    const G = 1.4 * power * soft;                     // 慣性で遅れる量
    const amag = Math.hypot(ax, ay);
    const hit = amag > 0.25 / power;
    const ahx = hit ? ax / amag : 0, ahy = hit ? ay / amag : 0;
    const press = K * R * 0.06 * power * soft;         // 触れている所のへこみ（つりあいで約 6%×強さ×柔らかさ）
    const ca = Math.cos(body.angle), sa = Math.sin(body.angle);

    for (let j = 0; j < RINGS.length; j++) {
      const w = RINGS[j];
      for (let s = 0; s < S; s++) {
        const i = idx(j, s) * 2;
        const ux = ca * COS[s] - sa * SIN[s], uy = sa * COS[s] + ca * SIN[s]; // 画面上での向き
        let fx = 0, fy = 0;
        if (hit) {
          // ぶつかった側（加速度と逆向き）は止まり、反対側ほど遅れて動く。横はふくらむ
          const d = ux * ahx + uy * ahy;
          const k = G * w * (0.55 + 0.45 * d);
          fx -= ax * k; fy -= ay * k;
          const bulge = G * w * amag * 0.35 * (1 - d * d);
          fx += ux * bulge; fy += uy * bulge;
        }
        for (const c of contacts) {
          const d = ux * c.nx + uy * c.ny;
          const f = (press + Math.min(c.depth, 3) * 0.02 * power) * w;
          if (d > 0.55) {
            const t = (d - 0.55) / 0.45;
            fx -= c.nx * f * t; fy -= c.ny * f * t;       // 触れている所はへこむ
          } else if (d > -0.3) {
            const t = 1 - Math.abs(d - 0.12) / 0.43;     // その横は少しふくらむ（体積が逃げる）
            fx += ux * f * 0.4 * t; fy += uy * f * 0.4 * t;
          }
        }
        v[i] += fx - K * o[i] - D * v[i];
        v[i + 1] += fy - K * o[i + 1] - D * v[i + 1];
      }
    }
    let size = 0;
    for (let j = 0; j < RINGS.length; j++) {
      const lim = 0.45 * R * RINGS[j];
      for (let s = 0; s < S; s++) {
        const i = idx(j, s) * 2;
        o[i] += v[i]; o[i + 1] += v[i + 1];
        const l = Math.hypot(o[i], o[i + 1]);
        if (l > lim) { o[i] *= lim / l; o[i + 1] *= lim / l; v[i] *= 0.5; v[i + 1] *= 0.5; }
      }
      // となりの点となめらかにつなぐ（とがらないように）
      const prev = o.slice(idx(j, 0) * 2, idx(j, S - 1) * 2 + 2);
      for (let s = 0; s < S; s++) {
        const i = idx(j, s) * 2, a = ((s + S - 1) % S) * 2, b = ((s + 1) % S) * 2, c = s * 2;
        o[i] += 0.2 * ((prev[a] + prev[b]) / 2 - prev[c]);
        o[i + 1] += 0.2 * ((prev[a + 1] + prev[b + 1]) / 2 - prev[c + 1]);
        size = Math.max(size, Math.abs(o[i]), Math.abs(o[i + 1]));
      }
    }
    m.size = size;
    m.active = size > QUIET;
  }

  // 外から揺らす。fn(ux, uy, w) が [vx, vy] を返す（ux,uy: 点の画面上の向き、w: 中心からの割合）
  function kick(body, fn) {
    const m = body.mesh;
    if (!m) return;
    const ca = Math.cos(body.angle), sa = Math.sin(body.angle);
    for (let j = 0; j < RINGS.length; j++) {
      for (let s = 0; s < S; s++) {
        const i = idx(j, s) * 2;
        const ux = ca * COS[s] - sa * SIN[s], uy = sa * COS[s] + ca * SIN[s];
        const [vx, vy] = fn(ux, uy, RINGS[j]);
        m.v[i] += vx; m.v[i + 1] += vy;
      }
    }
    m.active = true;
  }

  // ---- 描画 ----
  // 三角形1枚ぶん、絵をゆがめて描く（src: スプライト画像の画素座標、dst: 画面の論理座標）
  function tri(g, img, s0x, s0y, s1x, s1y, s2x, s2y, d0x, d0y, d1x, d1y, d2x, d2y) {
    const u1 = s1x - s0x, v1 = s1y - s0y, u2 = s2x - s0x, v2 = s2y - s0y;
    const det = u1 * v2 - u2 * v1;
    if (Math.abs(det) < 1e-6) return;
    const x1 = d1x - d0x, y1 = d1y - d0y, x2 = d2x - d0x, y2 = d2y - d0y;
    const a = (x1 * v2 - x2 * v1) / det, c = (x2 * u1 - x1 * u2) / det;
    const b = (y1 * v2 - y2 * v1) / det, d = (y2 * u1 - y1 * u2) / det;
    const e = d0x - a * s0x - c * s0y, f = d0y - b * s0x - d * s0y;
    // つなぎ目にすき間が見えないよう、切り取る三角形を少しだけ外に広げる
    const cx = (d0x + d1x + d2x) / 3, cy = (d0y + d1y + d2y) / 3;
    const grow = (x, y) => {
      const dx = x - cx, dy = y - cy, l = Math.hypot(dx, dy) || 1;
      return [x + (dx / l) * 0.6, y + (dy / l) * 0.6];
    };
    const p0 = grow(d0x, d0y), p1 = grow(d1x, d1y), p2 = grow(d2x, d2y);
    g.save();
    g.beginPath();
    g.moveTo(p0[0], p0[1]); g.lineTo(p1[0], p1[1]); g.lineTo(p2[0], p2[1]);
    g.closePath();
    g.clip();
    g.transform(a, b, c, d, e, f);
    g.drawImage(img, 0, 0);
    g.restore();
  }

  // sp: { c: canvas, x, y, w, h }（中心からの論理座標）。cx, cy: 中心。
  // zoom: 合体直後のふくらみ。sx, sy, bottom: ゲームオーバーでつぶれる量と、つぶれの基準になる下端
  // px: 論理座標1あたりの画素数（キャッシュの解像度）
  // peek: 同じフレームで2回目に描くとき。動きの記録とキャッシュを触らず、網目でそのまま描く
  function draw(g, body, sp, cx, cy, zoom, sx, sy, bottom, px, peek = false) {
    const m = body.mesh;
    if (peek) { drawMesh(g, body, sp, cx, cy, zoom, sx, sy, bottom); return; }
    let moved = 0;
    for (let i = 0; i < m.o.length; i++) moved = Math.max(moved, Math.abs(m.o[i] - m.last[i]));
    m.last.set(m.o);
    const still = zoom === 1 && sx === 1 && sy === 1 && moved < 0.4;
    if (!still) { drawMesh(g, body, sp, cx, cy, zoom, sx, sy, bottom); return; }
    // ほぼ止まっている: 形と向きがほとんど変わっていなければ、前に描いた絵をそのまま置く
    let c = m.cache;
    let same = c && c.sp === sp && c.px === px && Math.abs(c.angle - body.angle) < 0.004;
    if (same) for (let i = 0; i < m.o.length && same; i++) same = Math.abs(m.o[i] - c.o[i]) < 0.6;
    if (!same) {
      const E = m.R * 1.5;
      const size = Math.ceil(E * 2 * px);
      if (!c || c.canvas.width !== size) c = m.cache = { canvas: Object.assign(document.createElement('canvas'), { width: size, height: size }) };
      const cg = c.canvas.getContext('2d');
      cg.setTransform(1, 0, 0, 1, 0, 0);
      cg.clearRect(0, 0, size, size);
      cg.setTransform(px, 0, 0, px, E * px, E * px);
      drawMesh(cg, body, sp, 0, 0, 1, 1, 1, 0);
      Object.assign(c, { sp, px, angle: body.angle, o: m.o.slice(), E });
    }
    g.drawImage(c.canvas, cx - c.E, cy - c.E, c.E * 2, c.E * 2);
  }

  function drawMesh(g, body, sp, cx, cy, zoom, sx, sy, bottom) {
    const m = body.mesh;
    const R = m.R, o = m.o;
    const ca = Math.cos(body.angle), sa = Math.sin(body.angle);
    const kx = sp.c.width / sp.w, ky = sp.c.height / sp.h;
    const src = new Float32Array(NV * 2), dst = new Float32Array(NV * 2);
    const put = (i, lx, ly, ox, oy) => {
      src[i * 2] = (lx - sp.x) * kx; src[i * 2 + 1] = (ly - sp.y) * ky;
      let x = cx + (ca * lx - sa * ly) * zoom + ox, y = cy + (sa * lx + ca * ly) * zoom + oy;
      x = cx + (x - cx) * sx;
      y = bottom + (y - bottom) * sy;
      dst[i * 2] = x; dst[i * 2 + 1] = y;
    };
    put(0, 0, 0, 0, 0);
    for (let j = 0; j < RINGS.length; j++) {
      for (let s = 0; s < S; s++) {
        const i = idx(j, s);
        put(i, COS[s] * R * RINGS[j], SIN[s] * R * RINGS[j], o[i * 2], o[i * 2 + 1]);
      }
    }
    const T = (a, b, c) => tri(g, sp.c,
      src[a * 2], src[a * 2 + 1], src[b * 2], src[b * 2 + 1], src[c * 2], src[c * 2 + 1],
      dst[a * 2], dst[a * 2 + 1], dst[b * 2], dst[b * 2 + 1], dst[c * 2], dst[c * 2 + 1]);
    for (let s = 0; s < S; s++) T(0, idx(0, s), idx(0, s + 1));
    for (let j = 1; j < RINGS.length; j++) {
      for (let s = 0; s < S; s++) {
        T(idx(j - 1, s), idx(j, s), idx(j, s + 1));
        T(idx(j - 1, s), idx(j, s + 1), idx(j - 1, s + 1));
      }
    }
  }

  return { attach, addContact, step, kick, draw, SPOKES: S };
})();
