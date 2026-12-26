## 1. フック

- [x] 1.1 `useStockItems.ts` に `optimisticWantToBuyRef` を足し、`handleToggleWantToBuy` で登録（楽観的な `setItems` と同時）・削除（成功時は `applyMutation` の後、失敗時は `catch` の先頭）を行い、`applyFetched` で保留中の商品の `wantToBuy` を上書きする。先に proposal のテストを書いて失敗を確かめてから実装し、通ることで確認する

## 2. 画面

- [x] 2.1 proposal の「ユーザーシナリオとテスト設計」で画面のテストが必要とされたものを足し、通ることを確認する

## 3. 検証

- [x] 3.1 上書きを外す・Map から消す時点をずらす（成功時に `applyMutation` の前に消す、失敗時に消し忘れる）など、実装を一時的に壊して、テストが落ちることを確かめる（戻す）
- [x] 3.2 `npx biome check`・`npx tsc --noEmit`・`npm test` がローカルで通り、push 後に `gh pr checks --watch` で CI（e2e を含む）が通ることを確認する

## 3.1 の結果（実装を一時的に壊して確かめた。すべて戻した）

| 壊し方 | 落ちたテスト |
|--------|-------------|
| 上書きしない（変更前の `useStockItems.ts`） | S-1 (a)(b)、S-3 (a)、S-5、S-7 (a)(b)、S-6（画面） |
| 上書きを `handleRealtimeChange` だけで行う | S-3 (a)、S-5、S-7 (a) |
| 取り直した値を反転する | S-1 (c)、S-3 (b)、S-7 (a)(b)、既存の #338「別の端末が同じ商品を true にしていたら…」 |
| 手元の商品をまるごと残す | S-1 (a)(b)(c)、S-7 (a)、既存の #338 同上 |
| 一覧にない id の商品を足し直す | S-2 (a)(b) |
| 成功しても Map から消さない | S-4 (a)、S-7 (a)(b) |
| 成功時に `applyMutation` の前で消す | S-7 (a)(b) |
| 失敗しても Map から消さない | S-4 (b)、S-3 (a)(b)、既存の失敗系テスト多数 |
| 完了で Map をまるごと空にする | S-3 (a) |
| 失敗時に消す時点を `finally` にずらす | 落ちない（同値な変更） |
| 成功時に消す時点を `finally` にずらす | 落ちない（同値な変更） |

