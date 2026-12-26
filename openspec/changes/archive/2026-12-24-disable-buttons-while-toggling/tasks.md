## 1. フック

- [x] 1.1 `useStockItems.ts` に `pendingToggleIds`（state）と同期判定用の ref を足し、`handleToggleWantToBuy` で保留の開始・終了（finally）と、保留中の再呼び出しの無視を実装する。先にフックのテスト（保留中の集合、成功・失敗後に外れる、2 回目は PATCH しない、2 商品の重なり）を書いて失敗を確かめてから実装し、通ることで確認する

## 2. カードと画面

- [x] 2.1 `ItemCard` / `ItemCardSimple` に `isTogglingWantToBuy` を足し、トグルと削除ボタンを無効にする。先にカードのテストを書いて失敗を確かめてから実装し、通ることで確認する
- [x] 2.2 `StockItemsClient` で `pendingToggleIds` をカードに渡す。PATCH を保留させたときに、その商品のボタンだけが無効になり、完了後に戻ることをテストで確認する

## 3. 検証

- [x] 3.1 design.md 6. の方法で、PATCH を遅らせた F-3 相当の手順が修正前は失敗し、修正後は通ることを確かめる（一時的な手順はコミットしない）。できなければ理由を書き、CI で確かめる
- [x] 3.2 `npx biome check`・`npx tsc --noEmit`・`npm test` がローカルで通り、push 後に `gh pr checks --watch` で CI（e2e を含む）が通ることを確認する

### 3.1 の結果

ローカルの e2e は実 Supabase の秘密情報が要るため動かさず、CI で確かめた。PR の 1 回目の CI で F-3 がまだ落ちたため（design.md の追記）、調査用の一時コミットで、F-3 だけを retry なし・trace 付きで繰り返した。

- e2e を直す前: 15 回中 3 回失敗（run 51607393650）。trace で原因を確認
- `setWantToBuy` を直した後: 15 回中 15 回、30 回中 30 回成功（run 51608163969、51608668689）
- 調査用の一時コミットは戻した

