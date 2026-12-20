## Why

買いたいの切り替え・削除・画像の変更・グループ名の変更・グループの作成のどれかが失敗すると、在庫一覧がまるごと「商品を取得できませんでした」に置き換わる（Issue #379）。変更が 1 件失敗しただけで一覧が見えなくなり、メッセージも的外れになる。原因は、変更ハンドラが一覧の取得と同じ `error` state に失敗を入れていること。

## What Changes

- `useStockItems` に、変更の失敗だけを表す `mutationError` と、それを消す `dismissMutationError` を足す。`error` は一覧の取得の失敗だけに使う
- 上の 5 つのハンドラは、失敗すると操作ごとの日本語メッセージを `mutationError` に入れ、成功すると消す
- `StockItemsClient` は、`mutationError` があるとき一覧の上に帯（`role="alert"`、× で閉じる）を出し、一覧は表示したままにする
- `handleSave`（#377 で直す）と `handleCreate`（作成モーダルに投げる）は変えない

## Capabilities

### New Capabilities

なし

### Modified Capabilities

- `stock-items-client-hook`: 「全 CRUD ハンドラがエラーを error state に反映する」で、5 つのハンドラの失敗を `error` ではなく `mutationError` に入れると定める
- `stock-items-list`: 「API error on mutation shows user-facing message」で、変更の失敗は一覧を残したまま一覧の上の帯に出すと定める

## Impact

- `frontend/src/app/stock-items/useStockItems.ts`（5 つのハンドラの catch、新しい state）
- `frontend/src/app/stock-items/StockItemsClient.tsx`（帯の表示）
- `useStockItems.test.ts` / `useStockItems.mutation.test.ts` の、失敗時に `error` がセットされることを確かめるテストを新しい振る舞いに合わせる
- #377 と同じ spec 要件（`stock-items-client-hook`）を書き換えるので、後にマージする側で衝突を解消する
