## 1. フック

- [ ] 1.1 proposal の「ユーザーシナリオとテスト設計」のフックのシナリオを `useStockItems` のテストに書き、今の実装で落ちることを確かめる
- [ ] 1.2 design D1 のとおり `handleStaleRejection` に番号を渡して反映済みなら捨て、1.1 と既存のテストが通ることを確かめる

## 2. 形式手法のずれ

- [ ] 2.1 `tools/tla/check.sh` を `auth-session`・`active-group`・`stock-items-sync` に流し、`useStockItems.ts` のずれ（終了コード 2）がモデルに影響しないことを確かめてから `--rehash` し、終了コード 0 にする

## 3. 検証

- [ ] 3.1 入口・更新後・取り直しの失敗後の判定と、取り直しの失敗を元の番号で比べることを、それぞれ一時的に外して、それぞれテストが落ちることを確かめる（戻す）。結果をこのファイルに表で残す
- [ ] 3.2 `npx biome check`・`npx tsc --noEmit`・`npm test` がローカルで通り、push 後に `gh pr checks --watch` で CI が通ることを確認する
