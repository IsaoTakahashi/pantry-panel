## Context

`EditItemModal` は `onSave(name, category).then(handleClose).catch(err => setError(...))` で、409 なら「その商品は登録済みです」、それ以外はメッセージをモーダル内に出す処理をすでに持っている。`useStockItems.handleSave` が失敗を捕まえてページの `error` に入れ、投げ直さないため、この catch に届かない。ページの `error` があると `StockItemsClient` は一覧の代わりに「商品を取得できませんでした」を出す。

承認済みの設計書: `docs/superpowers/specs/2026-12-20-edit-modal-save-error-design.md`

## Goals / Non-Goals

**Goals:**
- 編集の保存に失敗したら、モーダル内にエラーを出して閉じず、一覧を残す

**Non-Goals:**
- 買いたいの切り替え・削除・画像の変更の失敗時の表示（#379）
- `EditItemModal` の変更

## Decisions

### D1. handleSave は失敗を投げ直し、ページの error に入れない
`handleCreate` と同じ形にする。try/catch を外す（または catch で投げ直す）。成功時の `applyMutation` と `setError(null)` はそのまま。`editingItem` は失敗時も保持し、モーダルを開いたままにする。

代替案: ページの error にも入れて投げ直す。モーダルの裏で一覧が「商品を取得できませんでした」に置き換わるため採らない。

### D2. つないだ状態のテストを足す
`EditItemModal.test.tsx` は onSave が reject するモックで確かめていたため、hook とつないだときのずれを検出できなかった。`StockItemsClient` を描画し、`updateStockItem` を `HTTP 409` とその他のエラーで reject させて、モーダル内にメッセージが出て閉じず、一覧が残ることを確かめる。

## Risks / Trade-offs

- [`handleSave` を呼ぶ箇所が他にあれば、投げ直された例外を受ける必要がある] → 呼び出しは `EditItemModal` の `onSave` だけであることを実装時に確かめる
