// タイムミラー: 画面に依存しない部分（プロンプト作り・Gemini API呼び出し・結果の読み取り）
// node のテストからも読めるように DOM を使わない。

export const DECADES = [10, 20, 30, 40, 50, 60, 70, 80, 90];

// 各年代で描く年齢（その年代のまん中あたり）
export function targetAge(decade) {
  return decade === 10 ? 16 : decade + 5;
}

// いまの年齢がどの年代か（9歳以下は10代、100歳以上は90代の枠に入れる）
export function decadeOf(age) {
  const d = Math.floor(age / 10) * 10;
  return Math.min(90, Math.max(10, d));
}

export function isPast(decade, age) {
  return decade < decadeOf(age);
}

// その年代のまん中の年（西暦）
export function yearAt(decade, age, now = new Date()) {
  const birth = now.getFullYear() - age;
  return birth + targetAge(decade);
}

// ---------- 画像 ----------

// 画像モデルの候補。上から順に試し、使えたものを覚えておく。
export const IMAGE_MODELS = [
  'gemini-nano-banana-2.1',
  'gemini-nano-banana-3',
  'gemini-3.1-flash-image',
  'gemini-2.5-flash-image',
];
export const TEXT_MODELS = [
  'gemini-3.6-flash',
  'gemini-3.5-flash-lite',
  'gemini-3-flash-preview',
  'gemini-2.5-flash',
];
const API_VERSIONS = ['v1beta', 'v1'];
const BASE = 'https://generativelanguage.googleapis.com';

export function buildImagePrompt({ decade, age, scene, now = new Date() }) {
  const t = targetAge(decade);
  const year = yearAt(decade, age, now);
  const when = decade < decadeOf(age) ? 'in the past' : 'in the future';
  const lines = [
    `Edit this photo. Show the SAME person ${when}, at about ${t} years old (around the year ${year}).`,
    'Identity must be clearly recognisable: keep the same face shape, eye shape and colour, eyebrows, nose, mouth, ears, skin tone and any distinctive marks. Change only what age changes.',
    decade < decadeOf(age)
      ? `Make them look younger, believably ${t} years old: smoother skin, fuller face, age-appropriate hairstyle.`
      : `Make them look older, believably ${t} years old: natural wrinkles, skin texture, hair greying or thinning as fits that age, slight changes in face fat.`,
    'Photorealistic head-and-shoulders portrait, looking at the camera, natural soft light, square framing, same pose as the input photo where possible.',
    `Clothing and hairstyle that a person would plausibly wear around ${year}.`,
  ];
  if (scene) {
    lines.push(`Background and outfit: ${scene}. Keep the face large and in focus.`);
  } else {
    lines.push('Simple softly blurred background.');
  }
  lines.push('Everyday, fully clothed, wholesome portrait. Output one image only, no text or captions in the image.');
  return lines.join('\n');
}

// Gemini を呼ぶ。モデル名やAPIの版が見つからない(404)ときは次の候補へ。
// fetchFn と store はテストで差し替えられるようにしている。
export async function callGemini({ key, models, body, fetchFn = fetch, store, storeKey, signal }) {
  const remembered = store?.get(storeKey);
  const combos = [];
  if (remembered) combos.push(remembered);
  for (const m of models) for (const v of API_VERSIONS) {
    if (!remembered || remembered.m !== m || remembered.v !== v) combos.push({ m, v });
  }
  let lastErr;
  for (const c of combos) {
    const url = `${BASE}/${c.v}/models/${encodeURIComponent(c.m)}:generateContent`;
    let res;
    try {
      res = await fetchFn(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify(body),
        signal,
      });
    } catch (e) {
      if (e?.name === 'AbortError') throw e;
      throw new ApiError('network', 'Googleにつながりませんでした。通信を確かめて、もう一度試してください。');
    }
    if (res.status === 404) { lastErr = new ApiError('model', 'AIのモデルが見つかりませんでした。'); continue; }
    let json = null;
    try { json = await res.json(); } catch { /* 空でも続ける */ }
    if (!res.ok) throw httpError(res.status, json);
    store?.set(storeKey, c);
    return { json, model: c.m };
  }
  throw lastErr || new ApiError('model', 'AIのモデルが見つかりませんでした。');
}

export class ApiError extends Error {
  constructor(kind, message) { super(message); this.kind = kind; }
}

function httpError(status, json) {
  const msg = json?.error?.message || '';
  if (status === 400 && /api key|API_KEY/i.test(msg)) return new ApiError('key', 'APIキーが正しくないようです。もう一度入れ直してください。');
  if (status === 401 || status === 403) return new ApiError('key', 'このAPIキーでは使えませんでした。キーが有効か、Gemini APIが使える設定か確かめてください。');
  if (status === 429) {
    if (/limit:\s*0|free.?tier/i.test(msg)) return new ApiError('billing', '画像を作るAIは無料枠では使えません。Google AI Studio で支払い設定（有料プラン）をオンにしてください。');
    return new ApiError('busy', 'いまAIが混み合っているか、使える回数の上限です。少し待ってから試してください。');
  }
  if (status >= 500) return new ApiError('busy', 'Google側で一時的なエラーが起きました。少し待ってもう一度試してください。');
  return new ApiError('other', `うまくいきませんでした（${status}）${msg ? '：' + msg.slice(0, 120) : ''}`);
}

export function imageBody({ prompt, photoBase64, mime = 'image/jpeg' }) {
  return {
    contents: [{ parts: [
      { inline_data: { mime_type: mime, data: photoBase64 } },
      { text: prompt },
    ] }],
    generationConfig: { responseModalities: ['TEXT', 'IMAGE'], imageConfig: { aspectRatio: '1:1' } },
  };
}

// 返事から画像を取り出す。なければ理由つきのエラー。
export function extractImage(json) {
  const cand = json?.candidates?.[0];
  for (const p of cand?.content?.parts || []) {
    const d = p.inlineData || p.inline_data;
    if (d?.data) return { mime: d.mimeType || d.mime_type || 'image/png', data: d.data };
  }
  const block = json?.promptFeedback?.blockReason;
  const fin = cand?.finishReason || '';
  if (block || /SAFETY|PROHIBITED|BLOCK|IMAGE_OTHER|RECITATION/i.test(fin)) {
    return { blocked: true, reason: block || fin };
  }
  return { blocked: true, reason: fin || 'NO_IMAGE' };
}

// ---------- 暮らしの予想 ----------

export const QUESTIONS = [
  { id: 'home', q: '生まれ育ったのは？', opts: ['大きな都会', '地方の町', '海の近く', '山や田んぼの近く', '海外'] },
  { id: 'off', q: '休みの日にしたいのは？', opts: ['家でのんびり', '体を動かす', '人と会う', '旅に出る', '何かを作る'] },
  { id: 'work', q: 'いまの仕事や立場に近いのは？', opts: ['会社員', '専門職・研究', 'お店・手仕事', '自分で事業', '学生', 'その他'] },
  { id: 'value', q: 'いちばん大事にしたいのは？', opts: ['お金と安心', '自由な時間', '家族や仲間', '挑戦と成長', '健康'] },
  { id: 'future', q: 'これから住んでみたいのは？', opts: ['今の町のまま', 'にぎやかな都会', '自然の多い田舎', '海外', 'まだ決めてない'] },
  { id: 'like', q: '好きなことをひとこと（なくてもOK）', free: true, placeholder: '例：ロードバイク、料理、ねこ' },
];

export function buildLifePrompt({ age, answers, now = new Date() }) {
  const lines = QUESTIONS
    .filter(q => answers[q.id])
    .map(q => `- ${q.q} ${String(answers[q.id]).slice(0, 60)}`);
  const cur = decadeOf(age);
  return [
    'あなたは楽しい「人生タイムライン」を作るストーリーテラーです。',
    `ある人はいま${age}歳です（今年は${now.getFullYear()}年）。本人の答え:`,
    ...lines,
    '',
    `この人の10代から90代まで、10年ごとに「どこで・どんな暮らしをしていたか（${cur}代より前）／していそうか（${cur}代とそれ以降）」を想像してください。`,
    '過去は答えから自然に推測し、未来は前向きで少しワクワクする予想にします。現実味のある範囲で、ユーモアを少し。',
    '病気・死・お金の額・宗教・政治・恋愛の相手など、立ち入った話は書かないでください。名前や実在の人物も出さないでください。',
    '',
    '次のJSONだけを返してください（説明文やコードの囲みは不要）:',
    '{"title":"この人の人生を一言で（20字以内）","decades":[{"decade":10,"place":"場所（15字以内）","life":"暮らしの様子（60字以内）","word":"その年代の本人のひとこと（25字以内）","scene_en":"short English description of a background setting and outfit for a portrait photo, no people other than the subject, no text"}]}',
    'decades は 10,20,30,40,50,60,70,80,90 の9つすべて、この順で。',
  ].join('\n');
}

export function lifeBody(prompt) {
  return {
    contents: [{ parts: [{ text: prompt }] }],
    generationConfig: { responseMimeType: 'application/json', temperature: 1 },
  };
}

export function parseLife(json) {
  const text = (json?.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('');
  let s = text.trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a < 0 || b < a) throw new ApiError('parse', '暮らしの予想を読み取れませんでした。');
  const obj = JSON.parse(s.slice(a, b + 1));
  const byDecade = {};
  for (const d of obj.decades || []) {
    const k = Number(d.decade);
    if (DECADES.includes(k)) {
      byDecade[k] = {
        place: clip(d.place, 20), life: clip(d.life, 90), word: clip(d.word, 35),
        scene: clip(d.scene_en, 220).replace(/[\r\n]+/g, ' '),
      };
    }
  }
  if (Object.keys(byDecade).length < 5) throw new ApiError('parse', '暮らしの予想を読み取れませんでした。');
  return { title: clip(obj.title, 30), byDecade };
}

function clip(v, n) {
  const s = typeof v === 'string' ? v.trim() : '';
  return s.length > n ? s.slice(0, n) + '…' : s;
}

// 決まった数ずつ並行して仕事をこなす
export async function runPool(items, limit, worker) {
  let i = 0;
  const run = async () => {
    while (i < items.length) {
      const idx = i++;
      await worker(items[idx], idx);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
}
