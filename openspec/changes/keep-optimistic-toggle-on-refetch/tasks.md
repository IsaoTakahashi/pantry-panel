## 1. フック

- [ ] 1.1 `useStockItems.ts` に `optimisticWantToBuyRef` を足し、`handleToggleWantToBuy` で登録（楽観的な `setItems` と同時）・削除（成功時は `applyMutation` の後、失敗時は `catch` の先頭）を行い、`applyFetched` で保留中の商品の `wantToBuy` を上書きする。先に proposal のテストを書いて失敗を確かめてから実装し、通ることで確認する

## 2. 画面

- [ ] 2.1 proposal の「ユーザーシナリオとテスト設計」で画面のテストが必要とされたものを足し、通ることを確認する

## 3. 検証

- [ ] 3.1 上書きを外す・Map から消す時点をずらす（成功時に `applyMutation` の前に消す、失敗時に消し忘れる）など、実装を一時的に壊して、テストが落ちることを確かめる（戻す）
- [ ] 3.2 `npx biome check`・`npx tsc --noEmit`・`npm test` がローカルで通り、push 後に `gh pr checks --watch` で CI（e2e を含む）が通ることを確認する
