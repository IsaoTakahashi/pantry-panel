## 1. 実装

- [ ] 1.1 `api.test.ts` に、proposal の S-1・S-2（`AbortSignal.timeout` を spy して、10_000 で呼ばれ signal が fetch に渡ること、打ち切ると `TimeoutError` で reject すること）を先に書き、失敗を確かめる。`fetchStockItems` の既存テストも S-1 と同じ形に強める。`api.ts` の定数を改名して `updateStockItem` に `signal: AbortSignal.timeout(...)` を付け、通ることを確かめる

## 2. 検証

- [ ] 2.1 `updateStockItem` の signal を外すと 1.1 のテストが落ちることを確かめる（戻す）
- [ ] 2.2 `npx biome check`・`npx tsc --noEmit`・`npm test` がローカルで通り、push 後に `gh pr checks --watch` で CI が通ることを確認する
