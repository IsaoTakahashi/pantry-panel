## Context

- `useStockItems.ts` の `handleToggleWantToBuy` は、`setItems` で対象商品の `wantToBuy` を先に反転し、`updateStockItem` を待つ。成功すれば API の値で置き換え（`applyMutation`）、失敗すれば対象商品だけ押す前の値に戻して一覧を取り直す（#338）
- `ItemCard` の削除ボタンは `disabled={item.wantToBuy}`。トグルボタンには `disabled` がない（保留中の扱いは Decision 4）。`ItemCardSimple` には削除ボタンがなく、トグルだけがある
- backend の `DELETE` は、DB の `want_to_buy` が true なら 409 を返す（`handler/stock_item.go`）
- 同じ商品のトグルを続けて押すと、PATCH が 2 つ同時に飛び、応答の順序によっては古い方の値が最後に画面に適用される

## Goals / Non-Goals

**Goals:**
- PATCH の保留中に、その商品の削除とトグルの再操作をできなくし、409 と逆順の上書きを起こさない
- 楽観的な表示（`aria-pressed` が押した直後に変わる）は保つ

**Non-Goals:**
- 編集モーダルからの更新（`handleUpdate`）、画像の設定の保留中の扱い
- backend の DELETE の競合（別の端末の PATCH との競合。#339 のモデルと、その修正 Issue で扱う）
- Realtime で届いた他の端末の変更と、保留中のトグルの関係（#338 の範囲）

## Decisions

1. **保留中の商品は、`useStockItems` の state `pendingToggleIds: ReadonlySet<string>` で持つ**。`handleToggleWantToBuy` の最初に id を足し、PATCH の成功・失敗のどちらでも `finally` で取り除く。state の更新は関数形式（`prev => new Set(prev)`）で行い、複数の商品の保留が重なっても互いを消さない
   - 保留が終わる時点: `handleToggleWantToBuy` の `try` / `catch` が済んだところ（`finally`）。成功時は `applyMutation` を `await` するので、古い一覧の表示中に成功した場合は、`applyMutation` の全件の取り直しが終わるまで保留が続く。失敗時は対象商品を戻して `setMutationError` したところで終わり、#338 の取り直し（`fetchStockItems(...).then(...)`）は待たない（待たなくても、戻した値と取り直しの値はどちらも確定した値なので、削除の 409 は起きない）
   - 代案: ref で持つ。再描画が起きないのでボタンの無効化に使えず、採らない
2. **保留中にもう一度呼ばれたら何もしない**（`handleToggleWantToBuy` の先頭で、id が保留中なら return）。ボタンを無効にするのが主で、これはキーボードやテストからの二重呼び出しへの備え。保留中かどうかは、state ではなく同期的に読める ref（`pendingToggleIdsRef`）で判定する（同じ描画の中で 2 回呼ばれても弾くため）。ref への追加は判定の直後、`setItems` の前に行い、取り除くのは state と同じ `finally` で行う。取り除き忘れると、その商品は二度と切り替えられなくなる
3. **フックは `pendingToggleIds` を返し、`StockItemsClient` がカードに `isTogglingWantToBuy={pendingToggleIds.has(item.id)}` を渡す**。カードの props に `isTogglingWantToBuy?: boolean`（既定 false）を足す
4. **カードでは、トグルボタンを `aria-disabled={isTogglingWantToBuy}`（`disabled` にしない）、削除ボタンを `disabled={item.wantToBuy || isTogglingWantToBuy}` にする**。トグルは `disabled` にするとキーボード操作の最中にフォーカスが body に落ちるので、`aria-disabled` でフォーカスを残す。`onClick` は保留中も呼ばれるが、`handleToggleWantToBuy` が保留中の id を ref で弾くので PATCH は飛ばない（Decision 2）。`aria-pressed` は今までどおり `item.wantToBuy`（楽観的な値）。見た目は、保留中のトグルに `cursor-wait` を付け、hover の色変化を外す
5. **テスト**
   - フック: PATCH を保留させた状態で、`pendingToggleIds` に id が入り、成功・失敗の後に外れること。保留中の 2 回目の呼び出しで PATCH が飛ばないこと。2 つの商品の保留が重なっても、片方の完了でもう片方が外れないこと
   - カード: `isTogglingWantToBuy` で両ボタンが無効になること、`aria-pressed` は変わらないこと
   - `StockItemsClient`: トグルを押して PATCH を保留させると、その商品のボタンだけが無効になり、完了後に戻ること
   - e2e: F-3 は変えずに安定するはず。確かめ方は tasks.md
7. **保留中のグループの切り替え**: 保留中の id はそのまま残り、PATCH の完了で外れる。商品の id はグループをまたいで一意なので、切り替え先のグループの商品のボタンが誤って無効になることはない。特別な処理はしない
8. **影響を受ける既存の e2e**: `realtime-sync.spec.ts`（preview）は「買いたい」を 2 回続けて押す。2 回目は 1 回目の PATCH の完了を待ってから押されるようになる（Playwright の click は有効になるまで待つ）。期待値は変わらない見込みだが、CI で確かめる。Playwright は `aria-disabled="true"` の要素も not enabled とみなして click を待つので、待ち方は `disabled` のときと変わらない
6. **e2e の確かめ方**: F-3 の失敗はサーバーの応答の遅さに依存する。そこで、PATCH を `page.route` で数秒遅らせた F-3 相当の手順を一時的に作り、修正前は 409 で失敗し、修正後は通ることをローカルで確かめる。ローカルで e2e を動かせない場合は、PR の CI で F-3 を何度か回して確かめる。一時的な手順はコミットしない

## Risks / Trade-offs

- [保留中はトグルを押し直せない] → PATCH は通常数百 ms で終わる。押し直しを取り消しとして扱う UI は、今は必要ない
- [トグルを `disabled` にするとフォーカスが外れる] → トグルは `aria-disabled` にしてフォーカスを保つ。削除ボタンは、押せないままで困らない（保留が終われば戻る）ので `disabled` のままにする
- [`useStockItems.ts` は #338 で最近変わった] → #338 はマージ済み。変更は `handleToggleWantToBuy` と戻り値に限る

## 追記: CI で見つかった残りの失敗（2026-12-24）

PR の CI で、F-3 がまだ 30 秒のタイムアウトで落ちた。F-3 だけを 15 回繰り返して trace を取ったところ、3 回落ちた。trace で原因を確かめた。

- PATCH の保留中に Realtime の取り直しが走る（e2e では、同じグループで並行して動く他のテストの変更がきっかけ）。サーバーが PATCH のコミット前に読んだ古い一覧が届き、楽観的な `wantToBuy` を押す前の値に戻す。PATCH が終わると API の値で正しく置き換わる
- e2e の `setWantToBuy` は、この一時的な値を `aria-pressed` から読んで「もう false」と判断し、トグルを押さずに削除へ進んでいた。サーバーは true のままなので削除ボタンは無効のままで、click が 30 秒待って落ちた

対応（ユーザーと合意）:
- e2e の `setWantToBuy`（`filter.spec.ts`）は、トグルの `aria-disabled` が外れる（PATCH が終わる）のを待ってから値を読み、押したあとも同じく待つ。この change で保留が画面に表れるようになったので、それを待つ
- 保留中に古い一覧で表示が一瞬戻る問題（プロダクト側）は、別 Issue で設計する

