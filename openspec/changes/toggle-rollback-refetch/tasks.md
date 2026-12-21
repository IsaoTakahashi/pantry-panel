## 1. テスト設計（test-design サブエージェント）

- [x] 1.1 specs の Scenario を、単体（vitest）と E2E のどちらで確かめるか対応表にし、proposal.md の「ユーザーシナリオとテスト設計」に残す
- [x] 1.2 実装に先立つ失敗するテスト（PATCH 保留中に同じ商品の別端末の切り替えが反映されたあと PATCH が失敗しても、取り直しでサーバーの値に落ち着く。取り直しも失敗したら書き戻した値と帯が残り、`error` は null）を `useStockItems.mutation.test.ts` に書き、意図どおり失敗することを確認する

## 2. 実装

- [x] 2.1 `handleToggleWantToBuy` の catch で、書き戻しと `setMutationError` のあとに通し番号に乗せた取り直しを 1 回発行する（design の Decisions）。1.2 のテストと既存のテストが通ることを確認する
- [x] 2.2 `npm test`・`npx tsc --noEmit`・`npm run lint`・`npm run build` が通ることを確認する

## 3. 確認

- [ ] 3.1 コードレビュー（code-review サブエージェント）を受け、重大な指摘を直す
- [ ] 3.2 CI（frontend / backend / e2e）が通ることを確認する
