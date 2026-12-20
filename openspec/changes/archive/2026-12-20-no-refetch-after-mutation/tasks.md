## 1. テスト設計（test-design サブエージェント）

- [x] 1.1 specs の各 Scenario を単体（vitest）と E2E（Playwright）のどちらで確かめるか対応表にし、proposal.md の「ユーザーシナリオとテスト設計」に残す。各 Scenario に検証手段が 1 つ以上あることを確認する
- [x] 1.2 2〜3 の実装に先立つ失敗するテストを書き、`npm test` で意図どおり失敗することを確認する

## 2. 一覧を書き換える純粋関数

- [x] 2.1 追加・置き換え・削除の純粋関数（D1）を作り、`sortedAt` 降順の位置、桁数の違う時刻、同じ時刻での安定性、同じ id の置き換えの単体テストが通ることを確認する

## 3. useStockItems の変更ハンドラ

- [x] 3.1 `applyLocal`（D2）を作り、書き換えより前に始めた取得の応答が捨てられること、あとに始めた取得は反映されること、グループが切り替わっていたら書き換えないことの単体テストが通ることを確認する
- [x] 3.2 `handleCreate`（D5 を含む）、`handleSave`、`handleImageSelect`、`handleConfirmDelete` を応答で書き換えるように変え、成功時に `fetchStockItems` が呼ばれないことを単体テストで確認する
- [x] 3.3 `handleToggleWantToBuy` を D4 に変え、true にすると先頭に移ること、失敗時に対象の 1 件だけ戻り他の変更が残ることの単体テストが通ることを確認する
- [x] 3.4 古い表示中の変更（D3）で全件を取り直して印が消える単体テストが通ることを確認する
- [x] 3.5 変更後の `fetchStockItems` 呼び出しを前提にしていた既存テストを新しい振る舞いに合わせ、`npm test`・`npx tsc --noEmit`・`npm run lint`・`npm run build` が通ることを確認する

## 4. 確認

- [x] 4.1 E2E の既存シナリオ（登録・編集・買いたい切り替え・削除・画像変更・Realtime の反映）が CI で通ることを確認する
- [x] 4.2 コードレビュー（code-review サブエージェント）を受け、重大な指摘を直す
- [x] 4.3 PR の preview で、登録・編集・削除・買いたい切り替えのあとに `GET /api/stock-items` を待たずにモーダルが閉じ一覧が変わることを確認する
