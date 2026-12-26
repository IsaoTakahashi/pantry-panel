## 1. 実装

- [ ] 1.1 `EditItemModal` / `CreateItemModal` の 409 以外の失敗の文言を固定にする。先にモーダルのテスト（`HTTP 500`・`TypeError("Failed to fetch")`・`TimeoutError` で固定の文言が出て、元の文言が出ないこと、409 は今のまま）を書いて失敗を確かめてから直す
- [ ] 1.2 `handleCreate` で、画像の更新だけの失敗を `mutationError` に出し、投げないようにする。先にフックと画面のテストを書いて失敗を確かめてから直す。既存の「失敗は呼び出し元に伝わる」テストを新しい振る舞いに直す

## 2. 検証

- [ ] 2.1 実装を一時的に壊して（固定の文言を `error.message` に戻す、画像の失敗を投げ直す）、テストが落ちることを確かめる（戻す）
- [ ] 2.2 `npx biome check`・`npx tsc --noEmit`・`npm test` がローカルで通り、push 後に `gh pr checks --watch` で CI（e2e を含む）が通ることを確認する。e2e にモーダルのエラー文言を見ているものがないか確かめる
