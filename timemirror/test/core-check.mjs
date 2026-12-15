// node timemirror/test/core-check.mjs  — 画面なしで core.js を確かめる
import assert from 'node:assert/strict';
import {
  DECADES, decadeOf, targetAge, yearAt, buildImagePrompt, imageBody, extractImage,
  callGemini, buildLifePrompt, parseLife, runPool, ApiError, IMAGE_MODELS,
} from '../core.js';

const now = new Date(2026, 11, 15);

assert.equal(decadeOf(39), 30);
assert.equal(decadeOf(5), 10);
assert.equal(decadeOf(104), 90);
assert.deepEqual(DECADES.map(targetAge), [16, 25, 35, 45, 55, 65, 75, 85, 95]);
assert.equal(yearAt(10, 39, now), 1987 + 16);
assert.equal(yearAt(90, 39, now), 1987 + 95);

const pPast = buildImagePrompt({ decade: 10, age: 39, now });
assert.match(pPast, /in the past/); assert.match(pPast, /younger/); assert.match(pPast, /2003/);
const pFut = buildImagePrompt({ decade: 70, age: 39, now, scene: 'a seaside cafe, linen shirt' });
assert.match(pFut, /in the future/); assert.match(pFut, /older/); assert.match(pFut, /seaside cafe/);

const body = imageBody({ prompt: 'x', photoBase64: 'AAA' });
assert.equal(body.contents[0].parts[0].inline_data.data, 'AAA');
assert.deepEqual(body.generationConfig.responseModalities, ['TEXT', 'IMAGE']);

// 画像の取り出し（camelCase と snake_case どちらも）
assert.equal(extractImage({ candidates: [{ content: { parts: [{ text: 'hi' }, { inlineData: { mimeType: 'image/png', data: 'QQ' } }] } }] }).data, 'QQ');
assert.equal(extractImage({ candidates: [{ content: { parts: [{ inline_data: { mime_type: 'image/jpeg', data: 'RR' } }] } }] }).mime, 'image/jpeg');
assert.equal(extractImage({ promptFeedback: { blockReason: 'SAFETY' } }).blocked, true);
assert.equal(extractImage({ candidates: [{ finishReason: 'IMAGE_SAFETY', content: { parts: [] } }] }).blocked, true);

// 404 なら次のモデル、成功した組み合わせを覚える
{
  const mem = {}; const store = { get: k => mem[k], set: (k, v) => { mem[k] = v; } };
  const seen = [];
  const fetchFn = async (url, opt) => {
    seen.push(url);
    assert.equal(opt.headers['x-goog-api-key'], 'KEY');
    if (url.includes('gemini-3.1-flash-image') && url.includes('/v1beta/')) {
      return { ok: true, status: 200, json: async () => ({ ok: 1 }) };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };
  const r = await callGemini({ key: 'KEY', models: IMAGE_MODELS, body: {}, fetchFn, store, storeKey: 's' });
  assert.equal(r.model, 'gemini-3.1-flash-image');
  assert.deepEqual(mem.s, { m: 'gemini-3.1-flash-image', v: 'v1beta' });
  seen.length = 0;
  await callGemini({ key: 'KEY', models: IMAGE_MODELS, body: {}, fetchFn, store, storeKey: 's' });
  assert.equal(seen.length, 1, '覚えた組み合わせを最初に使う');
}

// エラーの種類
const err = async (status, message) => {
  try {
    await callGemini({ key: 'K', models: ['m'], body: {}, fetchFn: async () => ({ ok: false, status, json: async () => ({ error: { message } }) }) });
  } catch (e) { return e; }
};
assert.equal((await err(400, 'API key not valid. Please pass a valid API key.')).kind, 'key');
assert.equal((await err(429, 'Quota exceeded ... limit: 0, model: gemini-x')).kind, 'billing');
assert.equal((await err(429, 'Resource exhausted')).kind, 'busy');
assert.equal((await err(503, 'overloaded')).kind, 'busy');
assert.equal((await err(404, '')).kind, 'model');
assert.ok((await err(400, 'API key not valid')) instanceof ApiError);

// 暮らしの予想
const lp = buildLifePrompt({ age: 39, answers: { home: '海の近く', like: 'ロードバイク' }, now });
assert.match(lp, /39歳/); assert.match(lp, /海の近く/); assert.match(lp, /ロードバイク/);
assert.doesNotMatch(lp, /休みの日/, '答えていない質問は入れない');
const decs = DECADES.map(d => ({ decade: d, place: `場所${d}`, life: 'くらし'.repeat(40), word: 'ひとこと', scene_en: 'a park\nat noon' }));
const life = parseLife({ candidates: [{ content: { parts: [{ text: '```json\n' + JSON.stringify({ title: 'たのしい人生', decades: decs }) + '\n```' }] } }] });
assert.equal(life.title, 'たのしい人生');
assert.equal(life.byDecade[50].place, '場所50');
assert.ok(life.byDecade[50].life.length <= 91);
assert.equal(life.byDecade[50].scene, 'a park at noon');
assert.throws(() => parseLife({ candidates: [{ content: { parts: [{ text: 'ごめんなさい' }] } }] }));

// 並行数
{
  let live = 0, max = 0; const done = [];
  await runPool([1, 2, 3, 4, 5, 6, 7, 8], 3, async (x) => {
    live++; max = Math.max(max, live);
    await new Promise(r => setTimeout(r, 5));
    done.push(x); live--;
  });
  assert.equal(max, 3); assert.equal(done.length, 8);
}

console.log('core-check: OK');
