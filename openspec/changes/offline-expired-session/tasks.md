## 1. テスト設計（test-design サブエージェント）

- [ ] 1.1 specs の各 Scenario を単体（vitest）と E2E（Playwright の `sw` project）のどちらで確かめるか対応表にし、proposal.md の「ユーザーシナリオとテスト設計」に残す
- [ ] 1.2 実装に先立つ失敗するテストを書く。少なくとも、getSession が `{ session: null, error: AuthRetryableFetchError }` を返すときに「ログインが必要です」が出ず中身が出ることの再現を含め、意図どおり失敗することを確認する

## 2. 実装

- [ ] 2.1 AuthContext に `sessionUnconfirmed`（D1, D2）と更新のやり直し（D4）を入れ、単体テストが通ることを確認する
- [ ] 2.2 AuthGuard を D3 のとおり変え、単体テストが通ることを確認する
- [ ] 2.3 `npm test`・`npx tsc --noEmit`・`npm run lint`・`npm run build` が通ることを確認する

## 3. 確認

- [ ] 3.1 コードレビュー（code-review サブエージェント）を受け、重大な指摘を直す
- [ ] 3.2 CI（frontend / e2e）が通ることを確認する
