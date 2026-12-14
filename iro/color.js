// 今日の色: 日付から毎日おなじお手本の色を作る仕組み（サーバー不要）
// お手本は「白・黒・赤・黄・青の絵の具を何滴か混ぜた色」として作るので、
// ゲームと同じ絵の具で必ずぴったり作れる。
(function (root) {
  'use strict';

  var EPOCH = '2026-12-14'; // #1 の日
  var JST_OFFSET = 9 * 3600 * 1000; // 日本時間 0 時に切り替わる
  var TIME_LIMIT = 30000; // 30 秒

  // 絵の具（反射率 0〜1）
  var PAINTS = [
    { id: 'white', name: '白', rgb: [1.0, 1.0, 1.0] },
    { id: 'black', name: '黒', rgb: [0.1, 0.1, 0.1] },
    { id: 'red', name: '赤', rgb: [0.88, 0.12, 0.15] },
    { id: 'yellow', name: '黄', rgb: [1.0, 0.86, 0.1] },
    { id: 'blue', name: '青', rgb: [0.08, 0.35, 0.85] },
  ];

  function jstDateKey(ms) { return new Date(ms + JST_OFFSET).toISOString().slice(0, 10); }
  function nextResetMs(key) { return Date.parse(key) + 86400000 - JST_OFFSET; }
  function dayNumber(key) { return Math.round((Date.parse(key) - Date.parse(EPOCH)) / 86400000) + 1; }

  function hashStr(s) {
    var h = 2166136261 >>> 0;
    for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
    return h;
  }
  function mulberry32(a) {
    return function () {
      a = (a + 0x6d2b79f5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // 絵の具らしい混ざり方: 反射率の重み付き幾何平均（黄＋青＝緑になる）
  // drops = [白, 黒, 赤, 黄, 青] の滴数。0滴なら null（まだ何も塗っていない）
  function mix(drops) {
    var total = 0, acc = [0, 0, 0];
    for (var i = 0; i < PAINTS.length; i++) {
      var n = drops[i] || 0;
      if (!n) continue;
      total += n;
      for (var c = 0; c < 3; c++) acc[c] += n * Math.log(PAINTS[i].rgb[c]);
    }
    if (!total) return null;
    return acc.map(function (a) { return Math.exp(a / total); });
  }

  function toHex(rgb) {
    return '#' + rgb.map(function (v) {
      var x = Math.round(Math.max(0, Math.min(1, v)) * 255);
      return (x < 16 ? '0' : '') + x.toString(16);
    }).join('');
  }

  // sRGB → CIELAB
  function lab(rgb) {
    var lin = rgb.map(function (v) { return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
    var X = (0.4124 * lin[0] + 0.3576 * lin[1] + 0.1805 * lin[2]) / 0.95047;
    var Y = 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
    var Z = (0.0193 * lin[0] + 0.1192 * lin[1] + 0.9505 * lin[2]) / 1.08883;
    var f = function (t) { return t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116; };
    var fx = f(X), fy = f(Y), fz = f(Z);
    return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
  }
  // CIEDE2000 色差
  function deltaE(rgb1, rgb2) {
    var a = lab(rgb1), b = lab(rgb2);
    var L1 = a[0], a1 = a[1], b1 = a[2], L2 = b[0], a2 = b[1], b2 = b[2];
    var rad = Math.PI / 180;
    var C1 = Math.hypot(a1, b1), C2 = Math.hypot(a2, b2), Cb = (C1 + C2) / 2;
    var G = 0.5 * (1 - Math.sqrt(Math.pow(Cb, 7) / (Math.pow(Cb, 7) + Math.pow(25, 7))));
    var a1p = (1 + G) * a1, a2p = (1 + G) * a2;
    var C1p = Math.hypot(a1p, b1), C2p = Math.hypot(a2p, b2);
    var h = function (x, y) { if (!x && !y) return 0; var v = Math.atan2(y, x) / rad; return v < 0 ? v + 360 : v; };
    var h1p = h(a1p, b1), h2p = h(a2p, b2);
    var dLp = L2 - L1, dCp = C2p - C1p, dhp = 0;
    if (C1p * C2p) { dhp = h2p - h1p; if (dhp > 180) dhp -= 360; else if (dhp < -180) dhp += 360; }
    var dHp = 2 * Math.sqrt(C1p * C2p) * Math.sin(dhp * rad / 2);
    var Lbp = (L1 + L2) / 2, Cbp = (C1p + C2p) / 2, hbp = h1p + h2p;
    if (C1p * C2p) { hbp = Math.abs(h1p - h2p) > 180 ? (h1p + h2p + (h1p + h2p < 360 ? 360 : -360)) / 2 : (h1p + h2p) / 2; }
    var T = 1 - 0.17 * Math.cos((hbp - 30) * rad) + 0.24 * Math.cos(2 * hbp * rad) + 0.32 * Math.cos((3 * hbp + 6) * rad) - 0.2 * Math.cos((4 * hbp - 63) * rad);
    var dTh = 30 * Math.exp(-Math.pow((hbp - 275) / 25, 2));
    var RC = 2 * Math.sqrt(Math.pow(Cbp, 7) / (Math.pow(Cbp, 7) + Math.pow(25, 7)));
    var SL = 1 + 0.015 * Math.pow(Lbp - 50, 2) / Math.sqrt(20 + Math.pow(Lbp - 50, 2));
    var SC = 1 + 0.045 * Cbp, SH = 1 + 0.015 * Cbp * T;
    var RT = -Math.sin(2 * dTh * rad) * RC;
    return Math.sqrt(Math.pow(dLp / SL, 2) + Math.pow(dCp / SC, 2) + Math.pow(dHp / SH, 2) + RT * (dCp / SC) * (dHp / SH));
  }
  // 近さ（%）: 色差 0 で 100%、色差 1 ごとに 2% 下がる（小数1桁）
  function score(target, mine) {
    if (!mine) return 0;
    return Math.round(Math.max(0, 100 - 2 * deltaE(target, mine)) * 10) / 10;
  }

  // その日の乱数でお手本の滴数を決める（色の系統が毎日ばらつくよう、先に系統を選ぶ）
  var FAMILIES = ['🟥', '🟧', '🟨', '🟩', '🟦', '🟪', '🟫'];
  function rawPuzzle(key, salt) {
    var rand = mulberry32(hashStr('iro:' + key + (salt || '')));
    var want = FAMILIES[(rand() * FAMILIES.length) | 0];
    var recipe, rgb, fallback = null;
    for (var tries = 0; tries < 3000; tries++) {
      recipe = [0, 0, 0, 0, 0];
      // 色の絵の具（赤・黄・青）から1〜2種類、白と黒はときどき。いつも2種類以上を混ぜる
      var colors = [2, 3, 4].sort(function () { return rand() - 0.5; }).slice(0, 1 + ((rand() * 2) | 0));
      colors.forEach(function (i) { recipe[i] = 1 + ((rand() * 3) | 0); });
      if (rand() < 0.6) recipe[0] = 1 + ((rand() * 3) | 0);
      if (rand() < 0.25) recipe[1] = 1;
      var kinds = recipe.filter(function (n) { return n > 0; }).length;
      var drops = recipe.reduce(function (a, b) { return a + b; }, 0);
      if (kinds < 2 || drops < 3) continue;
      rgb = mix(recipe);
      var L = lab(rgb), chroma = Math.hypot(L[1], L[2]);
      // 暗すぎ・白すぎ・くすみすぎは使わない
      if (!(L[0] > 25 && L[0] < 90 && chroma > 20)) continue;
      if (!fallback) fallback = { recipe: recipe, rgb: rgb };
      if (emojiFor(rgb) === want) return { recipe: recipe, rgb: rgb };
    }
    return fallback;
  }

  var cache = {};
  function puzzleFor(key) {
    if (cache[key]) return cache[key];
    var prevKey = new Date(Date.parse(key) - 86400000).toISOString().slice(0, 10);
    var prev = rawPuzzle(prevKey);
    var t = rawPuzzle(key);
    // 前の日とほとんど同じ色なら引き直す
    for (var i = 1; i < 10 && deltaE(t.rgb, prev.rgb) < 15; i++) t = rawPuzzle(key, '#' + i);
    var p = { key: key, number: dayNumber(key), rgb: t.rgb, hex: toHex(t.rgb), recipe: t.recipe };
    cache[key] = p;
    return p;
  }

  // 結果の色をいちばん近い絵文字の四角に
  var SQUARES = [
    ['🟥', [0.87, 0.18, 0.2]], ['🟧', [0.96, 0.55, 0.13]], ['🟨', [0.99, 0.83, 0.2]],
    ['🟩', [0.47, 0.7, 0.33]], ['🟦', [0.33, 0.6, 0.93]], ['🟪', [0.67, 0.5, 0.8]],
    ['🟫', [0.6, 0.4, 0.3]], ['⬛', [0.15, 0.15, 0.15]], ['⬜', [0.95, 0.95, 0.95]],
  ];
  function emojiFor(rgb) {
    var best = null, bd = Infinity;
    SQUARES.forEach(function (s) { var d = deltaE(rgb, s[1]); if (d < bd) { bd = d; best = s[0]; } });
    return best;
  }

  var api = {
    EPOCH: EPOCH, TIME_LIMIT: TIME_LIMIT, PAINTS: PAINTS,
    jstDateKey: jstDateKey, nextResetMs: nextResetMs, dayNumber: dayNumber,
    mix: mix, toHex: toHex, deltaE: deltaE, score: score, puzzleFor: puzzleFor, emojiFor: emojiFor,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Iro = api;
})(this);
