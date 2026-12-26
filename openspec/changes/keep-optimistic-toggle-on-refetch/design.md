## Context

- `useStockItems.ts` の `handleToggleWantToBuy` は、保留中の id を ref（`pendingToggleIdsRef: Set`、同じ描画内の二重呼び出しの判定用）と state（`pendingToggleIds`、ボタンの無効化用）で持つ（#408）。成功時は `applyMutation`（古い一覧の表示中は全件の取り直し、そうでなければ `applyLocal` で置き換え）、失敗時は対象を戻して #338 の取り直しを走らせ、`finally` で保留を外す
- 一覧全体を置き換えるのは `applyFetched`（Realtime の通知・初回・古い一覧の表示中の取り直し・#338 の取り直し・`applyLocal` のあとの取り直し）。通し番号（`latestFetchRef` / `lastAppliedRef`）で、反映済みより古い取得は捨てる。PATCH の保留中に始まった取得は捨てられないので、コミット前に読まれた一覧が届くと楽観的な値を上書きする

## Goals / Non-Goals

**Goals:** 保留中の取り直しで、押した商品の `wantToBuy` が押す前の値に戻らない。他の変更は失わない

**Non-Goals:**
- 編集モーダル・画像の設定の保留中の扱い（楽観的更新をしていない）
- 保留中に取り直した一覧の並び（押した後の値で並べ直さない）
- 他の端末が同じ商品を保留中に切り替えた場合の決着（PATCH の結果か #338 の取り直しで、今までどおりサーバーの値に落ち着く）

## Decisions

1. **押した後の `wantToBuy` を `optimisticWantToBuyRef: Map<string, boolean>`（id → 値）で持つ**。二重呼び出しの判定用の `pendingToggleIdsRef: Set` と state の `pendingToggleIds` はそのまま（理由は Decision 3）
2. **`applyFetched` で、取り直した一覧の各商品について、Map にある id なら `wantToBuy` だけを Map の値にする**。一覧にない id は何もしない（削除されたまま）。上書きは `applyFetched` の中だけで行い、`setItems(data)` の直前で data を写し替える
   - 代案: 描画のときに items と Map を合成する。items の state が実際の表示と食い違い、`applyLocal` の更新関数などが合成前の値を読むので採らない
   - 代案: 保留中に始まった取得を捨てる。他の商品の変更まで失うので採らない
3. **Map から消す時点は、成功時は結果を反映し終えたあと（`applyMutation` の後）、失敗時は `catch` の先頭（書き戻しの前）**。state の `pendingToggleIds` は今までどおり `finally` で外す
   - 成功時: 古い一覧の表示中は、`applyMutation` が全件を取り直す間に通し番号を進めないので、それより前に始まった取得（マウント時の取得、保留中に始まった Realtime の取り直し）が先に届くと反映される（テスト設計で確認）。`applyMutation` の前に消すと、その一覧で押す前の値に戻る。後で消せば上書きが効く。`applyMutation` 自身の取り直しや `applyLocal` の置き換えはコミット後の値なので、上書きが残っていても同じ値になる
     - 代案: 古い一覧の分岐で取り直しの前に通し番号を進める。古い取得を捨てると他の商品の変更も一時的に失うので採らない
     - 代案: Non-Goal として受け入れる。spec の「保留中は押した後の値を示す」が破れるので採らない
   - 失敗時: 押す前の値に戻すので、書き戻しより前に消す。#338 の取り直しはそのあとに届き、そのまま反映される
   - 保留の判定（Set、`finally` まで）と取り直しの上書き（Map）を分けるのは、失敗時に終わる時点が違うため。判定を Map で兼ねると、失敗時に Map から消してから `finally` までの間に同じ商品の 2 回目の PATCH が飛びうる
4. **上書きは `wantToBuy` だけ**。`sortedAt` を含む他のフィールドと並びは取り直した値のまま。取り直した一覧にない商品（削除された）は戻さない。PATCH の成功後の `replaceStockItem` は一覧にない id を足さないので、削除された商品は PATCH の完了後も戻らない
5. **テスト**: フックで、保留中に取り直しを解決させて値が保たれること、他の商品・他のフィールドの変更が反映されること、削除された商品は消えること、PATCH の成功・失敗後の取り直しはそのまま反映されること。画面で `aria-pressed` が保たれること。e2e は追加しない見込み（テスト設計で判断）

## Risks / Trade-offs

- [保留中の並びが押す前のまま] → PATCH は通常 1 秒以内に終わり、成功で先頭に移る
- [他の端末が保留中に同じ商品を逆に切り替えた] → 保留中は押した値を見せ続け、PATCH の結果（最後に書いた方の値）で落ち着く。今も PATCH の結果が最後に反映されるので変わらない
