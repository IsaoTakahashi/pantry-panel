## 1. テスト設計（test-design サブエージェント）

- [ ] 1.1 specs の Scenario と `stock-item-edit` の「重複名のエラー」「その他のエラー」を、単体（vitest）と E2E のどちらで確かめるか対応表にし、proposal.md の「ユーザーシナリオとテスト設計」に残す
- [ ] 1.2 実装に先立つ失敗するテスト（hook の投げ直し、`StockItemsClient` でつないだ状態の 409 とその他のエラー）を書き、意図どおり失敗することを確認する

## 2. 実装

- [ ] 2.1 `handleSave` を D1 のとおり変え、`handleSave` の呼び出しが `EditItemModal` だけであることを確かめる。新しいテストと既存テストが通ることを確認する
- [ ] 2.2 `npm test`・`npx tsc --noEmit`・`npm run lint`・`npm run build` が通ることを確認する

## 3. 確認

- [ ] 3.1 コードレビュー（code-review サブエージェント）を受け、重大な指摘を直す
- [ ] 3.2 CI（frontend / e2e）が通ることを確認する
