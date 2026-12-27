## Context

#413 で `optimisticWantToBuyRef`（id → 押した後の wantToBuy）を入れ、`applyFetched` で一覧を置き換えるときに保留中の商品の `wantToBuy` を上書きしている。変更の成功を手元に反映する `applyLocal` は `setItems((prev) => update(prev))` で、上書きしない。

## Goals / Non-Goals

**Goals:** トグルの保留中に同じ商品の編集・画像の変更が成功しても、その商品の `wantToBuy` は押した後の値のまま

**Non-Goals:**
- 保留中の編集・画像の変更のボタンを無効にすること（ユーザーの選択で採らない）
- 編集・画像の変更の保留中の扱い（楽観的更新をしていない）

## Decisions

1. **上書きを関数 `withOptimisticWantToBuy(list)` にまとめ、`applyFetched` と `applyLocal` の両方で使う**。`applyLocal` は `setItems((prev) => withOptimisticWantToBuy(update(prev)))`
   - 代案: `handleSave`・`handleImageSelect` の `replaceStockItem` に渡す商品だけを上書きする。経路ごとに書く必要があり、今後の変更の経路で漏れうるので採らない
   - 「保留中の商品の wantToBuy は押した後の値」を一覧の反映の一か所で守る、という #413 の考えを手元の書き換えにも広げる
2. **トグル自身の成功の反映も `applyLocal` を通るが、変えない**。成功時は `applyMutation` の後に Map から消すので、反映の時点ではまだ上書きがかかる。ただし API が返す値は押した後の値と同じなので結果は変わらない
3. **失敗時は今までどおり**。`catch` の先頭で Map から消してから押す前の値に戻すので、編集で反映した他のフィールドは残り、wantToBuy は押す前に戻る

## Risks / Trade-offs

- トグルの成功の応答が、サーバーの都合で押した後の値と違う値を返すことは想定しない（PATCH は送った値を書く）。仮に違っても、Map から消した後の取り直しでサーバーの値に落ち着く
