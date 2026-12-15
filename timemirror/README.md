# タイムミラー

1枚の顔写真といまの年齢から、10代〜90代の顔を Google の画像AI（Gemini）で描くブラウザアプリ。任意で質問に答えると、各年代の「どこで・どんな暮らし」もAIが予想し、絵の背景や服に反映します。

- 公開URL（main にマージ後）: https://jumpei-kitamura.github.io/my-first-app/timemirror/
- 必要なもの: Gemini APIキー（Google AI Studio で作成、画像AIは有料プランのみ）。1回＝8枚で約0.27ドル。
- 写真・答え・キーはブラウザから Google の Gemini API に直接送るだけで、このサイトには保存しない。キーは「覚えておく」をオンにしたときだけ端末の localStorage に置く。
- いまの年代のマスは元の写真をそのまま使い、残り8年代を生成する。

## ファイル
- `index.html` 画面と見た目
- `app.js` 画面の動き（撮影・質問・生成・拡大・まとめ画像）
- `core.js` プロンプト作り、Gemini 呼び出し（モデルが見つからないときは次の候補へ）、結果の読み取り
- `test/core-check.mjs` `node timemirror/test/core-check.mjs` で core.js を確認
