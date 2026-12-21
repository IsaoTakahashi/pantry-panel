## Context

`useStockItems` は、一覧の取得（main fetch・Realtime の再取得・古い表示時の取得）と変更後の手元の書き換え（`applyLocal`）を、1 本の通し番号（`latestFetchRef` / `lastAppliedRef`）で順序付けている。取得の応答は `applyFetched` で、すでに反映した番号より前に発行されたものを捨てる。

`handleToggleWantToBuy` だけは楽観的に `items` を書き換え、失敗すると対象の商品の `wantToBuy` を押す前の値に書き戻す。この 2 つの `setItems` は通し番号に乗っていない。案の比較は設計書 `docs/superpowers/specs/2026-12-22-toggle-rollback-refetch-design.md` にある。

## Goals / Non-Goals

**Goals:**
- 切り替えの失敗のあと、一覧がサーバーの値で落ち着く（他の端末の同時の切り替え、サーバーでは成功していた PATCH の両方）

**Non-Goals:**
- 楽観的な書き換えそのものを通し番号に乗せること（押す前に始めた取得で一瞬戻るのは、成功時の `applyLocal` で落ち着く）
- 他の変更ハンドラの失敗時の扱い（楽観的な書き換えをしていない）
- TLA+ モデルの更新（#319）

## Decisions

- **書き戻しのあと、通し番号に乗せて 1 回取り直す。** `catch` で書き戻しと `setMutationError` をしたあと、`effectiveGroupId` があれば `fetchId = ++latestFetchRef.current` で `fetchStockItems` を発行し、`applyFetched(fetchId, effectiveGroupId, data)` で反映する。番号を発行時に取るので、取り直しより後に始まった取得や書き換えが先に反映されていれば、この応答は捨てられる。グループが切り替わっていれば `applyFetched` のグループ判定で捨てられる。
  - 代わりの案 A（押した後に反映があれば書き戻さない）は、取得の反映と `applyLocal` を区別する別の番号が要り、サーバーでは成功していた PATCH を直せない。
  - 代わりの案 B'（まだ楽観的な値のときだけ書き戻す）は、まれな競合で一瞬古い値が見えるのを避けるだけで、条件が増える。
- **書き戻しはすぐ行う。** 取り直しの応答を待たずに書き戻す。圏外で取り直しも失敗したときに、楽観的な値が残らないようにする。
- **取り直しの失敗は捨てる。** `handleRealtimeChange` と同じく `.catch(() => {})`。切り替えの失敗はすでに `mutationError` で知らせている。
- **取り直しはハンドラの完了を待たせない。** `handleToggleWantToBuy` の Promise は今までどおり書き戻しと `setMutationError` の後に解決する。取り直しは投げっぱなしにする（`handleRealtimeChange` と同じ形）。
- **アクセストークンは `accessTokenRef.current` を使う。** 失敗までの間にトークンが更新されていても新しいトークンで取る（`applyLocal` の取り直しと同じ）。

## Risks / Trade-offs

- [競合したとき、書き戻した古い値が一瞬見えてからサーバーの値に変わる] → 頻度は低く、最後は正しい値で落ち着く。目立つようなら案 B' に変える。
- [切り替えの失敗のたびに GET が 1 回増える] → 失敗時だけで、多くは圏外なので取り直しも即座に失敗する。
- [古い一覧の表示中に切り替えが失敗した場合] → `applyFetched` は古い表示の印も消す。取り直しが成功すれば最新で置き換わるので、正しい動き。
