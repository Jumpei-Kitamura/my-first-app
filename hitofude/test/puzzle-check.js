// 使い方: node hitofude/test/puzzle-check.js
// これから1年分の問題を作り、どれも「スタートから全マスを一度ずつ」で解けることを確かめる
const P = require('../puzzle.js');
const start = Date.parse(P.EPOCH);
let bad = 0, slowest = 0;
for (let d = 0; d < 365; d++) {
  const key = new Date(start + d * 86400000).toISOString().slice(0, 10);
  const t = Date.now();
  const p = P.puzzleFor(key);
  slowest = Math.max(slowest, Date.now() - t);
  if (!P.isSolved(p, p.answer) || p.solutions < 1) { bad++; console.log('NG', key); }
}
console.log(bad ? `NG ${bad}問` : 'OK 365問すべて解ける', `（1問の生成は最長 ${slowest}ms）`);
process.exit(bad ? 1 : 0);
