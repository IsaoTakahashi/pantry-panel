## 1. フック

- [x] 1.1 proposal の「ユーザーシナリオとテスト設計」のシナリオを `useStockItems` のテストに書き、今の実装で落ちることを確かめる
- [x] 1.2 design D1・D2 のとおり `applyMutation` の古い表示中の分岐を直し、1.1 と既存のテストが通ることを確かめる

## 2. 形式手法のずれ

- [x] 2.1 `tools/tla/check.sh` を `auth-session`・`active-group` に流し、`useStockItems.ts` のずれ（終了コード 2）がモデルに影響しないことを確かめてから `--rehash` して終了コード 0 にする。`active-group` の README の行番号も合わせる。`stock-items-sync` は #435 の対応待ちで記録し直さない（判定が expect.tsv と一致することだけ確かめる）

## 3. 検証

- [x] 3.1 応答の反映をやめる・取り直しを await して投げる・取り直しの失敗を握りつぶす（`handleStaleRejection` に渡さない）・番号を進める、をそれぞれ一時的に入れてテストが落ちることを確かめる（戻す）。結果をこのファイルに表で残す
- [ ] 3.2 `npx biome check`・`npx tsc --noEmit`・`npm test` がローカルで通り、push 後に `gh pr checks --watch` で CI が通ることを確認する

## 3.1 の結果（実装を一時的に壊して確かめた。すべて戻した）

テストはすべて `useStockItems.mutation.test.ts`。S-1・S-2・S-4・S-8 は 5 操作の `it.each`（5 件ずつ）。

| 壊し方 | 落ちたテスト |
|--------|-------------|
| 応答の反映をやめる（古い表示中の `setItems` を消す） | S-1（5 件）、S-2（5 件）、S-7 |
| 取り直しを await して投げる（`handleStaleRejection` の代わりに `throw`） | S-1（5 件）、S-4（5 件）、S-7 |
| 取り直しの失敗を握りつぶす（`handleStaleRejection` に渡さない） | S-4（5 件） |
| 番号を進める（古い表示中も `lastAppliedRef.current = ++latestFetchRef.current`） | S-5、#413 の S-7 (a)(b) |
