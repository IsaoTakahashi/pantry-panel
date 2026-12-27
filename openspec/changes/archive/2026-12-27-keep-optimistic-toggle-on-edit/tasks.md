## 1. フック

- [x] 1.1 proposal の S-1〜S-3 を `useStockItems.mutation.test.ts` に書き、今の実装で S-1 が落ちることを確かめる
- [x] 1.2 `useStockItems.ts` で上書きを `withOptimisticWantToBuy` にまとめ、`applyLocal` でも使う。S-1〜S-3 と既存のテストが通ることを確かめる

## 2. 画面

- [x] 2.1 proposal の S-4 を `StockItemsClient.test.tsx` に書き、実装前に落ち、実装後に通ることを確かめる

## 3. 検証

- [x] 3.1 `applyLocal` の上書きを外すなど、実装を一時的に壊してテストが落ちることを確かめる（戻す）
- [x] 3.2 `npx biome check`・`npx tsc --noEmit`・`npm test` がローカルで通り、push 後に `gh pr checks --watch` で CI が通ることを確認する

## 3.1 の結果（実装を一時的に壊して確かめた。すべて戻した）

| 壊し方 | 落ちたテスト |
|--------|-------------|
| `applyLocal` で上書きしない（変更前と同じ） | S-1 (a)(b)、S-4 |
| `applyFetched` で上書きしない | #413 の S-1 (a)(b)、S-3 (a)、S-5、S-7 (a)(b)、画面の Realtime のテスト |
| 失敗時に Map から消さない | 既存の失敗系テスト多数（13 件） |
