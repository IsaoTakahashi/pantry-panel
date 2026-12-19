## 1. 実装

- [x] 1.1 `frontend` に `@vercel/speed-insights` を依存として追加する
- [x] 1.2 `frontend/src/app/layout.tsx` の `<body>` 末尾に `@vercel/speed-insights/next` の `<SpeedInsights />` を置く（新しい自動テストは書かない。理由は proposal.md の「ユーザーシナリオとテスト設計」）

## 2. 検証

- [x] 2.1 `npm run lint`・`npx tsc --noEmit`・`npm test`・`npm run build` が通る
- [x] 2.2 `--project=mock` の E2E がすべて通る。特に `e2e/ssr-stock-items.spec.ts`（JS 無効でも初期 HTML に在庫が出る）（S-1・S-2）
- [ ] 2.3 GitHub Actions の PR パイプライン（frontend / backend / e2e）が通る

## 3. 本番での確認（マージ後）

- [ ] 3.1 ユーザーが Vercel の管理画面で Speed Insights を有効にする
- [ ] 3.2 本番で `/stock-items` を開き、`/_vercel/speed-insights/script.js` の読み込みと `/_vercel/speed-insights/vitals` への送信が、Service Worker のキャッシュを通らずに 2xx で返ることを確認する（S-3・S-4）。あわせて、これらのレスポンスに `Server-Timing: claims;dur=...` が付いていないかを見る。付いていれば middleware が送信のたびに動いているので、matcher から `_vercel` を外す別 Issue を作る
- [ ] 3.3 数時間〜1 日後、Vercel の Speed Insights 画面でルート `/stock-items` にデータが入っていることを確認する（S-3）
