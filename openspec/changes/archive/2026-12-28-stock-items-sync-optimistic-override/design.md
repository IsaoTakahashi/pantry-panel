## Context

- モデル（#412、change `stock-items-sync-tla`）は、一覧を「反映済みの書き込みの集合」で表す。最後に実装と照らしたのは de2df14（#417）
- その後の `useStockItems.ts` の変更
  - #419（#413）：`optimisticWantToBuyRef`（id → 押した値）。切り替えの開始で入れ、成功時は `applyMutation` の後、失敗時は `catch` の先頭で消す。`applyFetched` は、取得した一覧のうち Map にある商品の wantToBuy を Map の値にする（`withOptimisticWantToBuy`）
  - #428（#424）：`applyLocal` も、更新後の一覧に同じ上書きをかける
  - #421：画像だけの失敗を帯に出す。`api.ts` の `updateStockItem` に時間切れが入った
  - #436（#396）：`handleStaleRejection` が、より新しい取得の反映後に届いた拒否を捨てる
- #413 の design.md は「他の端末が保留中に同じ商品を逆に切り替えた場合、PATCH の結果（最後に書いた方の値）で落ち着く」としている。他の端末の書き込みが自分の PATCH より後にコミットされた場合はこれが成り立たない、というのがレビューの指摘

## Goals / Non-Goals

**Goals:**
- 上書きをモデルに入れ、指摘された手順が今のコードで起きるかを確かめる
- 起きるなら、それを切り分ける設定と、残りの経路が成り立つことを守る pass の設定を持つ（#415 の `Current` / `CurrentNoOverwrite` と同じ形）

**Non-Goals:**
- プロダクトコードの修正、Issue の作成
- 古い一覧を表示している間の経路（`staleActiveRef`、#396 の `handleStaleRejection`）。元の change の Non-Goals のまま
- 画像だけの失敗の表示（#421）。帯の文言で、一覧の同期には関係しない

## Decisions

### D1. 上書きの表し方
PATCH は押した値をそのまま送る（`{ wantToBuy: !item.wantToBuy }`。反転ではない）ので、切り替えの書き込み t.w がコミットされると、その商品へのより前の want_to_buy の書き込みはすべて上書きされる。上書きが画面の値を DB と食い違わせるのは、t.w より後にコミットされ、その商品を逆の値にする書き込み（他の端末の切り替え）だけ。

- 他の端末の書き込みに `tgt`（その書き込みが、どの切り替えの商品を押した値と逆にするか。切り替えの id の集合）を持たせる。コミットのときに、その時点で保留中でコミット済みの切り替えの id から非決定的に選ぶ（`Masked` は `x.id > t.w.id` を求めるので、ほかの切り替えを選んでも隠れる書き込みは変わらない）。`OptimisticOverride /\ MaskNewer` のときだけ選び、それ以外は `{}`（他の設定の状態空間を増やさない）
- `Masked(list)`：保留中でコミット済みの切り替え t について、`t.id \in x.tgt /\ x.id > t.w.id` の書き込み x。`Respond` は `f.snap \ Masked(f.snap)`、`ApplyLocal` は置き換えた一覧から `Masked` を除く。どちらも、その時点で保留中の切り替えで決める（`withOptimisticWantToBuy` は反映のときに ref を読む）。`ToggleOk(t)` の `applyLocal` では t はまだ保留中（Map を消すのは `applyMutation` の後）
- `Kept`：`OverwriteNewer` で `applyLocal` が消しうる X から、保留中の切り替えのコミット済みの書き込みを除く（#424 の上書きが守る分）
- `ToggleFail` は上書きしない（Map は `catch` の先頭で消す）
- PATCH のコミット前に隠れる書き込みは入れない。コミットされれば t.w より前で上書きされ、失敗すれば取り直しで戻る
- 隠す書き込みを部分集合で非決定的に選ぶ形は採らない。同じ書き込みが取得ごとに隠れたり隠れなかったりする、実際には起きない手順が反例になる（最初の試作で、取得では見え `applyLocal` でだけ隠れる反例が出た）

### D2. 設定と期待

| 設定 | `OverwriteNewer` | `OptimisticOverride` | `MaskNewer` | 期待 |
|---|---|---|---|---|
| `Current` | TRUE | TRUE | TRUE | fail（#415） |
| `CurrentNoOverwrite` | FALSE | TRUE | TRUE | fail（#435 の発見） |
| `CurrentNoOverwriteNoMask` | FALSE | TRUE | FALSE | pass |
| `Incident338`・`Incident389`・`PerPathGuard` | FALSE | FALSE | FALSE | fail（今までどおり） |

`CurrentNoOverwrite` の名前と意味（#415 の経路だけを除いた今のコード）は変えず、期待を fail にする。名前を残したまま上書きを外して pass にすると、今のコードの経路を含まない保証になるため（#435 の指摘そのもの）。`CurrentNoOverwriteNoMask` では `Masked` が空で、`OverwriteNewer = FALSE` なので `Kept` も効かず、旧 `CurrentNoOverwrite` と同じ状態空間になる。

### D3. covered.tsv
`api.ts` を足す。モデルは `fetchStockItems` が 1 回の GET、`updateStockItem` が 1 回の PATCH で、時間切れ（#421 で PATCH にも入った）ではコミットされたのに応答が失われうる（`ToggleFailCommitted`）ことに頼っている。

### D4. #435 の直し方（推奨）
この change ではプロダクトコードを変えないが、レビューで直し方を比べ、次のように結論した。

- (a) 推奨：切り替えが成功したら、`pending` に関わらず必ず取り直す。連番に乗った取り直しが PATCH の後の一覧を運び、隠れた書き込みが戻る。モデルのコピーで `CurrentNoOverwrite` の `ToggleOk` に種類 `local` の取り直しを必ず起こさせると pass した（2,970,157 状態）
- (b) 上書きが隠したときだけ印を立てて取り直す：`applyLocal` の上書きは `setItems` に渡す関数の中で走り、遅れて走ることも StrictMode で 2 回走ることもあるので、印が取り直すかを決める時点に間に合わないことがある
- (c) `updatedAt` を比べて新しい行を上書きしない：取得は PATCH の応答より先に届くことがあり、そのとき PATCH の `updatedAt` は分からない。`updated_at = NOW()` は文の開始時刻でコミット順ではなく、クライアントの時計で比べればずれもある。正しく判定できない

(a) でも上書きが一時的に隠すことは残るので、`MaskNewer = FALSE` は (a) を表さない。(a) を入れて `CurrentNoOverwrite` を pass にするときは、`ToggleOk` の取り直しをモデルに入れる。

## Risks / Trade-offs

- [`tgt` は他の端末の書き込みだけ] 自分の別の切り替えの書き込みは隠れない。同じ商品の切り替えは重ならない（#411）ので、保留中の切り替えより後の自分の切り替えは別の商品で、隠れない
- [pass の設定では上書きが働かない] 集合の上では、上書きが落ち着いた状態に効くのは「新しい書き込みを隠す」と「#424 の書き込みを守る」だけで、`CurrentNoOverwriteNoMask` ではどちらも働かない。上書きが働いていることは、`CurrentNoOverwrite` の変異（両方の上書きを外すと pass）で示す
- [`Masked` は上限を広げると広めになる] `MaxRemote` ≥ 2 では、隠れた書き込みのあとに別の書き込みが押した値に戻しても隠れたままで、偽の反例が出る。CI の上限では起きない。pass を期待する設定の上限を広げる前に精密にする
