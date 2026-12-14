// 今日の一筆がき: 日付から毎日同じ問題を作る仕組み（サーバー不要）
// 1. 日付をシードにした乱数で穴をばらまき、残りのマスを全部一度ずつ通るルートを実際に探す
// 2. 見つかったルートの始点をスタートにする → 必ず一筆で解ける
// 3. いくつか候補を作り、解き方の数がほどよいもの（5通りくらい）を選ぶ
(function (root) {
  'use strict';

  var W = 6, H = 6;
  var EPOCH = '2026-12-14'; // #1 の日
  var JST_OFFSET = 9 * 3600 * 1000; // 日本時間 0 時に問題が切り替わる

  function jstDateKey(ms) {
    return new Date(ms + JST_OFFSET).toISOString().slice(0, 10);
  }
  function nextResetMs(ms) {
    var d = new Date(ms + JST_OFFSET);
    var next = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
    return next - JST_OFFSET;
  }
  function dayNumber(key) {
    return Math.round((Date.parse(key) - Date.parse(EPOCH)) / 86400000) + 1;
  }

  // 文字列 → 32bit シード
  function hashStr(s) {
    var h = 2166136261 >>> 0;
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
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

  function neighbors(c) {
    var x = c % W, y = (c / W) | 0, out = [];
    if (x > 0) out.push(c - 1);
    if (x < W - 1) out.push(c + 1);
    if (y > 0) out.push(c - W);
    if (y < H - 1) out.push(c + W);
    return out;
  }
  function adjacent(a, b) {
    var ax = a % W, ay = (a / W) | 0, bx = b % W, by = (b / W) | 0;
    return Math.abs(ax - bx) + Math.abs(ay - by) === 1;
  }

  // 全マスを通るランダムなルート（バックバイト法）
  function randomHamiltonianPath(rand) {
    var path = [];
    for (var y = 0; y < H; y++) {
      for (var i = 0; i < W; i++) path.push(y * W + (y % 2 ? W - 1 - i : i));
    }
    var steps = W * H * 60;
    for (var s = 0; s < steps; s++) {
      if (rand() < 0.5) path.reverse();
      var end = path[path.length - 1];
      var nb = neighbors(end);
      var n = nb[(rand() * nb.length) | 0];
      if (n === path[path.length - 2]) continue;
      var idx = path.indexOf(n);
      var tail = path.slice(idx + 1).reverse();
      path = path.slice(0, idx + 1).concat(tail);
    }
    return path;
  }

  // 解き方の数を数える（上限 cap で打ち切り）
  function countSolutions(cells, start, cap) {
    var inBoard = {}, total = 0;
    cells.forEach(function (c) { inBoard[c] = true; });
    var visited = {};
    var count = 0;
    total = cells.length;
    function free(c) { return inBoard[c] && !visited[c]; }
    function degree(c) {
      var d = 0, nb = neighbors(c);
      for (var i = 0; i < nb.length; i++) if (free(nb[i])) d++;
      return d;
    }
    function dfs(cur, depth) {
      if (count >= cap) return;
      if (depth === total) { count++; return; }
      var nb = neighbors(cur);
      // 枝刈り: まだ通っていないマスで、行き止まり（cur 以外から入れない）が2つ以上ならだめ
      var deadEnds = 0;
      for (var i = 0; i < cells.length; i++) {
        var c = cells[i];
        if (!free(c)) continue;
        var d = degree(c) + (adjacent(c, cur) ? 1 : 0);
        if (d === 0) return;
        if (d === 1) { deadEnds++; if (deadEnds > 1) return; }
      }
      for (var j = 0; j < nb.length; j++) {
        var n = nb[j];
        if (!free(n)) continue;
        visited[n] = true;
        dfs(n, depth + 1);
        visited[n] = false;
      }
    }
    visited[start] = true;
    dfs(start, 1);
    return count;
  }

  // 穴をばらまいた盤面で、全マスを一度ずつ通るルートを探す（見つからなければ null）
  function findRoute(cells, rand, limit) {
    var inBoard = {}, visited = {}, nodes = 0;
    cells.forEach(function (c) { inBoard[c] = true; });
    function free(c) { return inBoard[c] && !visited[c]; }
    function onward(c) {
      var d = 0, nb = neighbors(c);
      for (var i = 0; i < nb.length; i++) if (free(nb[i])) d++;
      return d;
    }
    var route = [];
    function dfs(cur) {
      if (++nodes > limit) return false;
      if (route.length === cells.length) return true;
      var nb = neighbors(cur).filter(free);
      // ランダムに混ぜてから、先の選択肢が少ないマスを優先（ワーンスドルフ法）
      for (var i = nb.length - 1; i > 0; i--) {
        var j = (rand() * (i + 1)) | 0, t = nb[i]; nb[i] = nb[j]; nb[j] = t;
      }
      nb.sort(function (a, b) { return onward(a) - onward(b); });
      for (var k = 0; k < nb.length; k++) {
        visited[nb[k]] = true; route.push(nb[k]);
        if (dfs(nb[k])) return true;
        visited[nb[k]] = false; route.pop();
      }
      return false;
    }
    for (var tries = 0; tries < 6; tries++) {
      var s = cells[(rand() * cells.length) | 0];
      visited = {}; visited[s] = true; route = [s]; nodes = 0;
      if (dfs(s)) return route;
    }
    return null;
  }

  function buildCandidate(rand) {
    for (var attempt = 0; attempt < 200; attempt++) {
      var holeCount = 4 + ((rand() * 4) | 0); // 穴は 4〜7 マス
      var all = [];
      for (var c = 0; c < W * H; c++) all.push(c);
      for (var i = all.length - 1; i > 0; i--) {
        var j = (rand() * (i + 1)) | 0, t = all[i]; all[i] = all[j]; all[j] = t;
      }
      var holes = all.slice(0, holeCount);
      var cells = all.slice(holeCount).sort(function (a, b) { return a - b; });
      var route = findRoute(cells, rand, 4000);
      if (route) return { route: route, holes: holes };
    }
    // 念のための予備: 穴なしのルート
    return { route: randomHamiltonianPath(rand), holes: [] };
  }

  var cache = {};
  function puzzleFor(key) {
    if (cache[key]) return cache[key];
    var rand = mulberry32(hashStr('hitofude:' + key));
    var best = null;
    for (var k = 0; k < 6; k++) {
      var cand = buildCandidate(rand);
      var cells = cand.route.slice().sort(function (a, b) { return a - b; });
      cand.solutions = countSolutions(cells, cand.route[0], 60);
      // 解き方が 5 通りくらいのものを選ぶ（1通りだけだと難しすぎ、多すぎると簡単すぎ）
      cand.score = Math.abs(Math.log(cand.solutions / 5));
      if (!best || cand.score < best.score) best = cand;
    }
    var cells = best.route.slice().sort(function (a, b) { return a - b; });
    var p = {
      key: key,
      number: dayNumber(key),
      w: W, h: H,
      cells: cells,           // 通るマス
      start: best.route[0],   // スタートのマス
      answer: best.route,     // 作ったときのルート（答えの一例）
      solutions: best.solutions,
    };
    cache[key] = p;
    return p;
  }

  // ルートが正解か（スタートから全マスを一度ずつ、となり同士で通る）
  function isSolved(p, route) {
    if (route.length !== p.cells.length || route[0] !== p.start) return false;
    var seen = {}, inBoard = {};
    p.cells.forEach(function (c) { inBoard[c] = true; });
    for (var i = 0; i < route.length; i++) {
      var c = route[i];
      if (!inBoard[c] || seen[c]) return false;
      if (i > 0 && !adjacent(route[i - 1], c)) return false;
      seen[c] = true;
    }
    return true;
  }

  var api = {
    W: W, H: H, EPOCH: EPOCH,
    jstDateKey: jstDateKey, nextResetMs: nextResetMs, dayNumber: dayNumber,
    puzzleFor: puzzleFor, isSolved: isSolved, adjacent: adjacent, countSolutions: countSolutions,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Hitofude = api;
})(this);
