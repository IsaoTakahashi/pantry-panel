## 1. テスト設計（test-design サブエージェント）

- [x] 1.1 specs の Scenario を、単体（vitest、hook と `StockItemsClient`）と E2E のどちらで確かめるか対応表にし、proposal.md の「ユーザーシナリオとテスト設計」に残す
- [x] 1.2 実装に先立つ失敗するテスト（hook の `mutationError` と `dismissMutationError`、`StockItemsClient` で切り替え・削除・画像の変更が失敗したときに帯が出て一覧が残ること、× と次の成功で帯が消えること）を書き、意図どおり失敗することを確認する

## 2. 実装

- [x] 2.1 `useStockItems` に `mutationError` / `dismissMutationError` を足し、5 つのハンドラを D1・D2 のとおり変える。既存の、失敗時に `error` がセットされることを確かめるテストを新しい振る舞いに合わせる
- [x] 2.2 `StockItemsClient` に D3 の帯を足す
- [x] 2.3 `npm test`・`npx tsc --noEmit`・`npm run lint`・`npm run build` が通ることを確認する

## 3. 確認

- [ ] 3.1 コードレビュー（code-review サブエージェント）を受け、重大な指摘を直す
- [ ] 3.2 CI（frontend / e2e）が通ることを確認する
