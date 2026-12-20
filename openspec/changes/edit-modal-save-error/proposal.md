## Why

商品の編集で保存に失敗すると、モーダルが閉じ、在庫一覧がまるごと「商品を取得できませんでした」に置き換わる。名前の重複（409）でも「その商品は登録済みです」が出ず、spec `stock-item-edit`（エラーをモーダル内に出し、閉じない）を満たしていない（Issue #377）。原因は `handleSave` が失敗をページ全体の `error` に入れ、呼び出し元に投げ直さないこと。

## What Changes

- `handleSave` は、保存の失敗をページの `error` に入れず、呼び出し元（編集モーダル）に投げ直す。`handleCreate` と同じ形にする
- 編集モーダルの既存の処理（409 なら「その商品は登録済みです」、それ以外ならメッセージ）が動き、モーダルは閉じず、在庫一覧も残る
- 成功時の動き（#371 の応答による書き換え、`setError(null)`）は変えない

## Capabilities

### New Capabilities

なし

### Modified Capabilities

- `stock-items-client-hook`: 「全 CRUD ハンドラがエラーを error state に反映する」で、`handleSave` を `error` state をセットするハンドラから外し、失敗を呼び出し元へ投げると定める

## Impact

- `frontend/src/app/stock-items/useStockItems.ts`（`handleSave` の catch）
- `useStockItems.test.ts`「handleSave が API エラーで error をセットする」を新しい振る舞いに合わせる
- `StockItemsClient` でつないだ状態のテストを足す（409 とその他のエラーでモーダル内にメッセージが出て閉じず、一覧が残る）
- 別 Issue #379: 買いたいの切り替え・削除・画像の変更の失敗で一覧が置き換わる件は扱わない
