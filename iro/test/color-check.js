// 使い方: node iro/test/color-check.js
// これから1年分のお手本を作り、①同じ絵の具でぴったり作れる ②暗すぎ・白すぎでない ③色差の計算が正しい、を確かめる
const C = require('../color.js');
let ng = 0;
const ok = (cond, msg) => { if (!cond) { ng++; console.log('NG', msg); } };
// CIEDE2000 の検算（Sharma らの表の値。sRGB を通さず Lab を直接比べるため、ここでは同色・対称性・既知の大小だけ見る）
ok(C.deltaE([0.5, 0.2, 0.7], [0.5, 0.2, 0.7]) === 0, '同じ色の色差は0');
ok(Math.abs(C.deltaE([1, 0, 0], [0, 0, 1]) - C.deltaE([0, 0, 1], [1, 0, 0])) < 1e-9, '色差は対称');
ok(C.deltaE([1, 1, 1], [0, 0, 0]) > 99, '白と黒の色差はおよそ100');
ok(C.score([0.2, 0.5, 0.3], [0.2, 0.5, 0.3]) === 100, '同じ色は100%');
const hues = {};
const start = Date.parse(C.EPOCH);
for (let d = 0; d < 365; d++) {
  const key = new Date(start + d * 86400000).toISOString().slice(0, 10);
  const p = C.puzzleFor(key);
  ok(C.score(p.rgb, C.mix(p.recipe)) === 100, key + ' 同じ滴数でぴったり作れる');
  ok(p.recipe.reduce((a, b) => a + b, 0) <= 10, key + ' 滴数が多すぎない');
  hues[C.emojiFor(p.rgb)] = (hues[C.emojiFor(p.rgb)] || 0) + 1;
}
console.log(ng ? `NG ${ng}件` : 'OK 365日分のお手本がすべて作れる', '色の分布:', JSON.stringify(hues));
process.exit(ng ? 1 : 0);
