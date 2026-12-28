# stock-items-sync: /stock-items の一覧と DB の同期モデル

/stock-items の一覧（`useStockItems.ts` の `items`）が、取り直し・手元への反映・Realtime の通知・買いたいの切り替えがどの順序で交互に起きても、処理が落ち着いたら DB と一致するかを、TLA+ でモデル化したもの（Issue #412、openspec change `stock-items-sync-tla` の design.md D1〜D6）。旧モデル（#318）を今のコードに合わせて作り直し、共通の検査基盤 `tools/tla/check.sh` に移した。

今のコード（`Current`）では性質が成り立つ。見つかっていた 2 つの経路は、openspec change `refetch-when-fetch-landed-during-mutation` の 1 つの修正で直った。応答を待つ間に取得が反映されていたら、応答を反映したあとに取り直す（定数 `RefetchIfFetchApplied`）。

- #415：自分の変更の応答を手元に反映すると、同じ商品へのより新しい書き込みが画面から消え、取り直しも起きない。直す前の挙動は `Incident415` として fail を期待して残している
- #435 の発見（#441）：買いたいの切り替えの保留中に他の端末が同じ商品をあとから切り替えると、楽観的な上書き（#419、#428）がその書き込みを隠し、取り直しも起きない。隠す取得は切り替えの応答を待つ間に反映されているので、同じ取り直しで直る（下の「#435 の直し方」）。取り直しなしの挙動は `CurrentNoOverwrite` として fail を期待して残している

```sh
tools/tla/check.sh tools/stock-items-sync            # 全設定を検査し、expect.tsv と照合する
tools/tla/check.sh --rehash tools/stock-items-sync   # 実装と照合し直したあと、covered.tsv のハッシュを更新する
```

終了コードは 0（期待どおり）、1（判定が期待と違う）、2（判定は期待どおりだが、covered.tsv の実装ファイルが変わった）、3（検査を実行できない）。2 が出たら、変わったファイルを下の対応表と見比べ、モデルを直すか、直す必要がないと確かめてから `--rehash` する。

## 性質

| 性質 | 種類 | 意味 |
|------|------|------|
| `TypeOK` | 不変条件 | 変数の型 |
| `SettledShowsLatest` | 不変条件 | 落ち着いた（`Settled`：待っている Realtime の通知が無く、進行中の取得が無く、応答待ちの自分の変更・切り替えが無い）とき、画面の一覧はコミット済みの書き込みをちょうど反映している（`shown = db`）。先行反映の印も残っていない（`optimistic = {}`） |

`optimistic = {}` の側は、`Settled` が切り替えの応答待ちが無いことを含み、切り替えが終わると印を消すので、常に成り立つ。

切り替えの保留中は、取得の反映（`applyFetched`）と手元への反映（`applyLocal`）が、その商品の wantToBuy を押した値で上書きする（#419、#428）。上書きは取得が先行反映を消さないためのものだが、押したあとに他の端末がその商品を逆の値にした書き込みも隠す。モデルではこれを `Masked` で表す（下の「action と実装の対応」）。

## 設定と期待する判定

| 設定 | `Guard` | `RefetchAfterToggleFailure` | `OverwriteNewer` | `OptimisticOverride` | `MaskNewer` | `RefetchIfFetchApplied` | 他端末 / 変更 / 切り替え | 期待 |
|------|------|------|------|------|------|------|------|------|
| `Current` | shared | TRUE | TRUE | TRUE | TRUE | TRUE | 1 / 1 / 1 | pass（`TypeOK`、`SettledShowsLatest`） |
| `Incident415` | shared | TRUE | TRUE | TRUE | TRUE | FALSE | 1 / 1 / 1 | fail（`SettledShowsLatest`） |
| `CurrentNoOverwrite` | shared | TRUE | FALSE | TRUE | TRUE | FALSE | 1 / 1 / 1 | fail（`SettledShowsLatest`、#435 の発見） |
| `CurrentNoOverwriteNoMask` | shared | TRUE | FALSE | TRUE | FALSE | FALSE | 1 / 1 / 1 | pass（`TypeOK`、`SettledShowsLatest`） |
| `Incident338` | none | TRUE | FALSE | FALSE | FALSE | TRUE | 1 / 0 / 0 | fail（`SettledShowsLatest`） |
| `Incident389` | shared | FALSE | FALSE | FALSE | FALSE | TRUE | 0 / 0 / 1 | fail（`SettledShowsLatest`） |
| `PerPathGuard` | perPath | TRUE | FALSE | FALSE | FALSE | TRUE | 1 / 0 / 1 | fail（`SettledShowsLatest`、採らなかった案） |

- `Current`：今のコード。`applyLocal` は応答の行で商品を置き換えるので、同じ商品のより新しい書き込みが一時的に消える（`OverwriteNewer = TRUE`）。切り替えの保留中は上書きが他の端末の新しい切り替えを一時的に隠す（`MaskNewer = TRUE`）。消えた・隠れた書き込みには自分の Realtime の通知があり、その取得（か、それを捨てて代わる取り直し）は、応答を待つ間に反映されていれば `fa` で、応答の時点で進行中なら `pending` で取り直しを起こし、応答のあとなら置き換えや上書きが済んだあとに反映される。だから落ち着く（下の「#435 の直し方」）
- `Incident415`：#415 を直す前（`Current` から `RefetchIfFetchApplied` だけを FALSE にした）。`applyLocal` は応答の時点で進行中の取得があるときだけ取り直す。#415 の経路でも #441 の経路でも破れうる
- `CurrentNoOverwrite`：今のコードのうち、`applyLocal` が同じ商品のより新しい書き込みを消さないものとし、#415 の取り直しも外した設定（#442 で #435 を見つけたときの意味のまま）。楽観的な上書きが他の端末の新しい切り替えを隠すので fail する。`RefetchIfFetchApplied` だけを TRUE にした写しは pass した（2,888,065 状態）。#415 の経路を除いても、#441 が #415 の取り直しで直ることを示す
- `CurrentNoOverwriteNoMask`：`CurrentNoOverwrite` のうち、上書きが切り替えの書き込みより後の書き込みを隠さないものとした設定。#415 の取り直しに頼らずに、他の経路（連番による破棄、`applyLocal` のあとの進行中の取得による取り直し、切り替え失敗後の取り直し）が壊れていないことを守る。集合の上では上書きがここで働く場面は無い（上書きが働いていることは下の「pass が自明でないこと」で示す）
- `Incident338`：#367 より前（Issue #338 の逆順の上書き）。取得の連番が無く、応答をすべて反映する。#367 より前には `applyLocal` も無い（変更のあとは取り直していた）ので、変更と切り替えは 0 にした
- `Incident389`：#389 より前（#378 のあと）。切り替えが失敗したとき、書き戻すだけで取り直さない
- `PerPathGuard`：取得の種類（realtime / local / toggle）ごとに、自分の種類で最後に反映した番号より古い応答だけを捨てる案

`Incident338`・`Incident389`・`PerPathGuard` の 3 設定は `OverwriteNewer = FALSE`・`OptimisticOverride = FALSE` にして、#415・#435 の経路で先に破れないようにした（`Incident338`・`Incident389` は #419 より前のコードでもある）。`RefetchIfFetchApplied` は今のコードと同じ TRUE にし、#415 の取り直しがあっても破れることを示す。`Incident338` には変更も切り替えも無く、`Incident389` と `PerPathGuard` の反例は切り替えの失敗（`ToggleFail*`）と取得の応答だけで `applyLocal` を通らないので、値は判定に効かない。上限も、それぞれの理由で破れる最小にした（`expect.tsv` の fail は破れる性質を 1 つだけ書く規則で、TLC は最初の破れで止まる）。

CI の設定（VIEW なし）の状態数と時間は、手元の 10 コアで `Current` が 3,188,862 状態（9 秒）、`CurrentNoOverwriteNoMask` が 2,188,894 状態（6 秒）。fail の 5 設定は TLC が複数のワーカーで動き最初の破れで止まるので、状態数は実行ごとに変わる（`Incident415` と `CurrentNoOverwrite` が数十万ほどで 1〜2 秒、他は数十〜数千で 1 秒ほど）。`check.sh` 全体で 20 秒ほど。

CI の設定より上限を広げた `Current` も、VIEW（下の「抽象化の前提」）を付けて手元の 10 コアで pass した：他端末 2 / 変更 1 / 切り替え 1 で 5,797,849 状態（39 秒）、1 / 2 / 1 で 12,178,773 状態（1 分 39 秒）、1 / 1 / 2 で 101,868,262 状態（17 分）。CI の上限（1 / 1 / 1）は VIEW を付けると 263,803 状態（2 秒）。CI では時間のかかるこれらを回さない。`MaxRemote = 2` では `Masked` が広め（下の「楽観的な上書き」の注）で、偽の反例が出うる側だが、出なかった。VIEW を付けて回すには、モデルと設定を同じ一時ディレクトリに写し、設定に `VIEW View` の行を足して上限を変え、TLC を直接動かす。

```sh
d=$(mktemp -d) && cp tools/stock-items-sync/model/StockItemsSync.tla "$d/" &&
  { sed 's/MaxRemote = 1/MaxRemote = 2/' tools/stock-items-sync/model/Current.cfg; echo 'VIEW View'; } >"$d/Wide.cfg" &&
  mise exec java -- java -XX:+UseParallelGC -cp ~/.cache/pantry-panel-tla/tla2tools-1.7.4.jar tlc2.TLC \
    -workers auto -cleanup -metadir "$d/states" -config "$d/Wide.cfg" "$d/StockItemsSync.tla"
```

## action と実装の対応

行番号は `covered.tsv` のハッシュの時点のもの（`useStockItems.ts`、`stockItemsList.ts`、`api.ts`、`useStockItemsRealtime.ts`）。

| action | 実装 | モデルでの扱い |
|--------|------|---------------|
| `Init` | `useStockItems.ts` の `useState(initialItems ?? [])`（106 行目）、メインの取得 effect が初回を飛ばす `consumedInitialItemsRef`（329〜336 行目）、`useStockItemsRealtime.ts` の SUBSCRIBED（49〜55 行目） | 一覧は DB と同じ（SSR の一覧）。最初の SUBSCRIBED の通知が 1 つ待っている |
| `RemoteWrite` | 他の端末の書き込み | `db` に書き込みを足し、Realtime の通知を 1 つ増やす。`OptimisticOverride` と `MaskNewer` が TRUE のときは、どの切り替えの商品を押した値と逆にするか（`tgt`）を選ぶ。選ぶのは、その時点で保留中でコミット済みの切り替えの中から（`Masked` は `x.id > t.w.id` を求めるので、ほかの切り替えを選んでも隠れる書き込みは変わらず、状態が分かれるだけ） |
| `MutationCommit` | `handleCreate`（530〜565 行目）、`handleSave`（567〜579 行目）、`handleConfirmDelete`（637〜656 行目）、`handleImageSelect`（670〜687 行目）の API 呼び出しがコミットされる。各ハンドラは最初の `await` の前に `since = appliedFetchCountRef.current` を取る（538、569、639、672 行目） | 応答までは画面が変わらないので、送信とコミットを 1 ステップにした。自分の書き込みにも Realtime の通知が来る。記録 `[w, fa]` を `fa = FALSE` で `mutPending` に入れる（下の「抽象化の前提」の「送信とコミットが 1 ステップ」） |
| `MutationResponse(m)` | 応答が届き `applyMutation(update, since)`（504〜528 行目）→ `applyLocal(groupId, update, since)`（230〜248 行目） | 下の `ApplyLocal(m.w, m.fa)` |
| `ApplyLocal(w, fa)` | `applyLocal` の `pending = latestFetchRef > lastAppliedRef`、`fetchAppliedSince = appliedFetchCountRef > since`、`lastAppliedRef = ++latestFetchRef`、`setItems((prev) => withOptimisticWantToBuy(update(prev)))`、`pending \|\| fetchAppliedSince` なら取り直し。`update` は `stockItemsList.ts` の `addStockItem`（21 行目）/ `replaceStockItem`（25 行目）/ `removeStockItem`（17 行目）で、API の応答（`stock_item_pg.go` の `UPDATE ... RETURNING` の行全体）で商品を置き換える | 同期的なので 1 ステップ。`list = ((shown \ X) ∪ Y) ∪ {w}`、`shown' = list \ Masked(list)`。X は画面にある w より後の書き込みの部分集合（`OverwriteNewer = FALSE` なら空。保留中の切り替えのコミット済みの書き込みは、上書きが値を守るので除く：`Kept`、#424）、Y は画面に無い w より前の書き込みの部分集合。`pending \/ (RefetchIfFetchApplied /\ fa)` なら取り直す。取り直しはどちらの理由でも 1 本で、種類は `local` |
| 上書き（`Masked`） | `withOptimisticWantToBuy`（196〜205 行目）。`optimisticWantToBuyRef` に、保留中の切り替えの商品の押した値がある | 保留中でコミット済みの切り替え t について、`t.id ∈ x.tgt` かつ `x.id > t.w.id` の書き込み x を除く。`MaskNewer = FALSE` なら何も除かない。下の「楽観的な上書き」 |
| `ToggleStart` | `handleToggleWantToBuy` の `since = appliedFetchCountRef.current`（584 行目）、Map への登録（585 行目）と先行反映（587〜591 行目） | 印 `optimistic` を付け、クリック時の一覧を `base` に残す。記録の `fa = FALSE`（PATCH を送る前から数える）。Map の中身は、保留中の切り替えの集合 `toggles` と同じ |
| `ToggleCommit(t)` | PATCH（`{ wantToBuy: !item.wantToBuy }`、593〜598 行目）がコミットされる | `db` に書き込みを足し、Realtime の通知を 1 つ増やす。`fa` はそのまま |
| `ToggleOk(t)` | 応答が届き `applyMutation(update, since)`（599 行目）→ `applyLocal`、そのあと Map から消す（600 行目） | `ApplyLocal(t.w, t.fa)` のあと印を消す。`ApplyLocal` の上書きは t を含む（同じステップで `toggles` から t を外すが、`Masked` は外す前の `toggles` で決める）。`applyLocal` の `setItems` に渡す関数は描画のときに走ることがあり、600 行目は `await applyMutation` の後なので、Map を消したあとに走りうる。t の商品については、`replaceStockItem` が押した値を持つ w1 の行を書くので、上書きがあってもなくても結果は同じ。`ApplyLocal` が発行する取り直しの `Respond` は後のステップなので、t を外したあとの `toggles` で上書きを決める（下の「抽象化の前提」の「取り直しの反映は Map を消したあと」） |
| `ToggleFailUncommitted(t)` | PATCH がコミットされずに失敗し、catch（602〜618 行目）。Map を先に消す（603 行目） | 書き戻し（下）、`RefetchAfterToggleFailure` なら取り直し（種類 `toggle`）。catch は同期的なので 1 ステップ。上書きはしない |
| `ToggleFailCommitted(t)` | PATCH はコミットされたが応答が失われ（`api.ts` の `updateStockItem` の時間切れ、67〜84 行目）、catch | 同上 |
| `Deliver` | `useStockItemsRealtime.ts` の postgres_changes（44〜48 行目）と SUBSCRIBED（49〜55 行目）→ `handleRealtimeChange`（489〜494 行目） | 通知を 1 つ減らし、連番を振って取得を発行する（種類 `realtime`） |
| `Read(f)` | `api.ts` の `fetchStockItems`（38〜48 行目）→ バックエンドの GET /api/stock-items（1 文の SELECT） | その時点の `db` を 1 ステップで読む |
| `Respond(f)` | `applyFetched`（211〜222 行目）の `fetchId < lastAppliedRef` なら捨てる、そうでなければ `lastAppliedRef = fetchId`、`appliedFetchCountRef += 1`（216 行目）、`setItems(withOptimisticWantToBuy(data))` | `Guard` で捨てる規則を切り替える。反映したら `shown' = f.snap \ Masked(f.snap)`、待っている記録（`mutPending` と `toggles` のすべて。切り替えは `"sent"` も含む）の `fa` を TRUE にする。捨てたときは `fa` を変えない。上書きは読んだ時点ではなく反映する時点の `toggles` で決める（`withOptimisticWantToBuy` は反映のときに ref を読む） |

`Guard` ごとの捨てる規則:
- `"shared"`（今のコード）：連番 < `lastApplied` なら捨てる。等しければ反映する
- `"none"`（#367 より前、Issue #338）：捨てない
- `"perPath"`：その取得の種類で最後に反映した番号より古ければ捨てる。`applyLocal` は `local` の種類の番号を進める。どのモードでも、`applyLocal` が連番を進めて `lastApplied` にし、`pending` なら取り直す動きは同じ

記録の真偽 `fa`：コードの `appliedFetchCountRef.current > since` に当たる。`since` は変更を送る前の `appliedFetchCountRef`（209 行目）で、`appliedFetchCountRef` は `applyFetched` が捨てずに反映した取得の数（自分の変更の反映 `applyLocal` と、捨てた取得は数えない）。モデルは数を持たず、記録を作ってから取得が 1 つでも反映されたかだけを持つ。

切り替えの書き戻し：コードは `item.wantToBuy`（クリック時の値）をその商品に書き戻す。集合で表すと、クリックのあとに画面に入った、その商品の want_to_buy を変える書き込み（自分の切り替え、他の端末の切り替え）が消え、クリック時に見えていて今は無いものが戻る。どれが同じ商品かは持たないので、`shown \ base` の任意の部分集合を消し、`base \ shown` の任意の部分集合を戻す。自分の作成・保存・画像・削除（種類 `mut`）は既存の商品の want_to_buy を変えないので除く。

楽観的な上書き（`OptimisticOverride`、#419・#428）：PATCH は押した値をそのまま送る（反転ではない）ので、切り替えの書き込み t.w がコミットされると、その商品へのより前の want_to_buy の書き込みはすべて上書きされる。上書きが画面を DB と食い違わせるのは、t.w より後にコミットされ、その商品を押した値と逆にする書き込み（他の端末の切り替え）だけ。そこで他の端末の書き込みに `tgt`（どの切り替えの商品を逆の値にするか）をコミットのときに選ばせ、`Masked` はそれだけを除く。決まった書き込みを除くので、同じ書き込みが取得ごとに隠れたり見えたりする手順は出ない。次のものは入れていない：
- PATCH のコミット前に隠れる書き込み。コミットされれば t.w より前なので上書きされ、失敗すれば catch の取り直しで戻る
- 自分の別の切り替えの書き込みが隠れること。同じ商品の切り替えは重ならない（#411）ので、保留中の切り替えより後の自分の切り替えは別の商品
- 他の端末の書き込みが押した値と同じ値を書く場合。`tgt` に含めない書き込み（隠れない）として表される

`Masked` は上限を広げると（`MaxRemote` ≥ 2）広めになる。他の端末の書き込み x が隠れたあと、別の書き込み y がその商品を押した値に戻しても、x は隠れたままになる。実際の画面の値は DB と同じなのに `shown ≠ db` になり、偽の反例が出うる。CI の上限（`MaxRemote = 1`）では起きない。`Current` の 2 / 1 / 1 はこの広めの `Masked` のまま pass した。

## 抽象化の前提

- **書き込みの集合**：一覧は「反映済みの書き込みの集合」で、値は見ない。同じ商品への書き込みの上書き関係（`applyLocal` の置き換え、切り替えの書き戻し）は、上の X / Y の部分集合で広めに表す。広めに表すので、実際には起きない手順で反例が出ることはあっても、起きる手順を見落とすことはない。`applyLocal` を和集合 `shown ∪ {w}` にすると置き換えで消える手順が無くなり、#415 が隠れて `Incident415` の #415 の経路が出なくなる（実際より狭いので、pass が安全側にならない）
- **GET は 1 文の SELECT**：取得はバックエンドで 1 回、原子的に `db` を読む（`backend/handler/stock_item.go` の `List`、`backend/repository/stock_item_pg.go`）。この前提しか使わないので、backend のファイルは `covered.tsv` に入れていない
- **取得は必ず応答する**：通信の失敗（`.catch(() => {})`）は入れない。失敗が続けば一致しないのは自明なため
- **すべての書き込みに Realtime の通知が来る**：購読が確立する前の書き込みは postgres_changes が届かず、そのために SUBSCRIBED の取り直しがある。モデルでは通知を取りこぼさないので、最初の SUBSCRIBED の取得は冗長になる（旧モデルと同じ）
- **送信とコミットが 1 ステップ**：`MutationCommit` は送信とコミットを 1 ステップにしているので、記録の `fa` はコミットのあとに反映された取得だけを数える。コードは送信の前に `since` を取るので、送信からコミットまでに反映された取得も数える。だからコードが取り直さないときはモデルも取り直さず、コードはモデルと同じかそれより多く取り直す。取り直しを増やしても落ち着いた状態の一致は崩れない（取り直しは連番に乗った 1 本の取得で、新しい書き込みを読むか、より新しい取得の反映のあとに捨てられるだけ）ので、モデルの pass はコードについても成り立つ。この「増やしても崩れない」は、`ApplyLocal` に任意の真偽 `r` を足して `pending \/ (RefetchIfFetchApplied /\ fa) \/ r` で取り直すようにした写しの `Current` が pass することで確かめた（3,724,145 状態）。切り替えは `ToggleStart`（PATCH を送る前）から数えるので、コードと同じ
- **取り直しの反映は Map を消したあと**：`ToggleOk` は `ApplyLocal` と、t を `toggles` から外すことを 1 ステップにしている。だから `ApplyLocal` が発行した取り直しの `Respond` は、いつも t の上書きが外れたあとになる。コードでは、`applyLocal` は `fetchStockItems(...).then(applyFetched)` を発行してすぐ戻り、`handleToggleWantToBuy` は `await applyMutation` の次のマイクロタスクで Map から消す（600 行目）。`fetchStockItems` は `fetch` の応答（タスクで届く）を待つので、取り直しの `applyFetched` はそのあとに走る。すでに解決した Promise を返す `fetchStockItems` だと先に走り、押した値で隠れたまま落ち着く（フックのテスト I-1 は取り直しを deferred にしている）
- **自分の変更の失敗は入れない**：作成・保存・削除・画像の変更がコミットのあとに応答だけ失敗しても、コードは画面を変えず取り直さない。Realtime の通知が直すので、性質には関係しない
- **入れていないもの**（design.md の Non-Goals）：グループの切り替えと推測グループ（#319）、古い一覧（保存済み HTML）を表示している間の取り直し（`staleActiveRef`、online / 画面復帰、`applyMutation` の古い表示中の分岐）、401 / 403 による消去と、古い表示中の拒否の扱い（`handleStaleRejection`。#396 で、より新しい取得の反映後に届いた拒否を捨てるようになった）、トークン更新（#362 からトークンは ref で、取り直さない）、変更の失敗の帯の文言（#421 の画像だけの失敗も含む）。`applyMutation` の古い表示中の分岐は、全件の取り直しを `await` して反映してから Map を消すので、その取り直しが他の端末の新しい切り替えを運ぶと上書きで隠れうる（#441 と同じ形、Issue #444。下の「#435 の直し方」の残り）
- **VIEW による状態の同一視**：`"shared"` のときだけ、捨てられることが決まった取得（連番 < `lastApplied`）の読んだ中身と、連番の絶対値を区別しない。生きている取得の順序と、捨てられる取得の数（読んだもの・まだ読んでいないもの）は区別する。`pending`（`latest > lastApplied`）は生きている取得があることと同じなので、これも保たれる。`fa` は `mutPending` と `toggles` の中にあり、VIEW はこれらを丸ごと残す。VIEW は連番による破棄を前提にするので、`"none"` と `"perPath"` では全変数で区別する。VIEW を付けると状態数は約 10 分の 1 になる（`Current` で 3,188,862 → 263,803）が、破棄の規則が壊れても気づけない（`Dropped` の `"shared"` の行を常に偽にしても pass する）。そのため CI の設定は VIEW を使わず、VIEW は上限を広げて手元で回すときだけに使う
- **画像つきの作成は 1 つの書き込み**：`handleCreate` は作成と画像の更新で 2 回コミットするが、`applyLocal` は最後の応答（両方を含む行）で 1 回だけ反映する（546〜560 行目）。両方を含む行なので、1 つの書き込みとして表しても結果は変わらない。`since` は作成を送る前に取る（538 行目）ので、画像の更新を待つ間に反映された取得も数える。画像の更新が失敗したとき（#421）は作成の行だけを反映する。画像の更新がコミットされたのに応答が失われた（`updateStockItem` の時間切れ）ときは、画像の書き込みは `applyLocal` を通らず Realtime の通知だけで届くので、他の端末の書き込みと同じ形になる
- **切り替え中の同じ商品の 2 回目のクリック**：#411（Issue #408）で、応答待ちの商品のトグルと削除は押せなくなった（`pendingToggleIdsRef` で同じ商品の 2 回目を弾く）。別の商品の切り替えは並行しうるが、`MaxToggles = 1` のモデルでは扱わない（上限を広げた 1 / 1 / 2 では入る）
- **自分の変更どうしの入れ替わり**（change `refetch-when-fetch-landed-during-mutation` の design D2）：同じ商品への自分の変更 2 つの応答が逆順に届き、遅れた応答が先の応答の書き込みを消す手順は、変更 + 切り替えが 2 以上で探索に入る。CI の `Current`（1 / 1 / 1）で変更と切り替えの組がどちらの順でも入り、変更どうしは上限を広げた 1 / 2 / 1 で入る。どちらも Realtime の通知か #415 の取り直しで落ち着くことを `Current` の pass が示す

## 反例

`check.sh` は TLC のログを一時ディレクトリに残し、最後の行に場所を出す。`<設定>.log` の `State N:` が反例の各手順。取得の `Read` と `Respond` は TLC のログでは `Next line ...` と表示されるので、`fetches` の `read` と `shown` の変化で読み分ける。w1、w2 は書き込みのコミット順。

### Incident415（#415 を直す前）

TLC の出力の一例（取得の応答の順序は実行ごとに変わる）。この実行は #415 の経路（変更の応答の置き換え）で破れた。`Incident415` は上書きも持つので、別の実行では下の `CurrentNoOverwrite` と同じ #441 の経路で破れることもある:

```
w1 = 自分の保存（mut）, w2 = 他の端末の書き込み（同じ商品）
  MutationCommit       w1 をコミット。応答はまだ                     db={w1}
  RemoteWrite          w2 をコミット                                 db={w1,w2}
  Deliver ×3           SUBSCRIBED・w1・w2 の通知で取得 1, 2, 3 を発行
  Read ×3              3 本とも {w1,w2} を読む
  Respond 1, 2, 3      順に反映。w1 の記録の fa が TRUE になる       shown={w1,w2}, lastApplied=3
  MutationResponse(w1) pending = 3 > 3 は偽で取り直さない。replaceStockItem が w1 の時点の行で
                       商品を置き換え、w2 が消える                    shown={w1}, lastApplied=4
```

`Current`（`RefetchIfFetchApplied = TRUE`）では、最後の `MutationResponse(w1)` で w1 の記録の `fa` が TRUE なので取り直し、取り直しが {w1,w2} を読んで落ち着く。

別の実行では、取得の一部だけが反映され、残りが進行中のまま `MutationResponse(w1)` が起きる。進行中の取得の番号が `lastAppliedRef` より古いと `latestFetchRef = lastAppliedRef` なので `pending` は偽で、取り直さない。そのあと残りの取得は連番で捨てられ、同じ状態で落ち着く。

自分の保存（画像の変更、切り替えの成功、作成も同じ）の応答が、同じ商品への他の端末の書き込みとその Realtime の取り直しより遅れて届くと、他の端末の変更が画面から消えたまま落ち着く。応答の中身はサーバーでのコミット時点の行なのに、`pending` はクライアントが取得を発行した順序しか見ないため、w1 のあとにサーバーが読んだ取得がすでに反映されていても取り直さない。#415 の修正は、応答を待つ間に反映された取得（w1 のあとに読んだかもしれない取得）があれば取り直す。作成の直後に他の端末がその商品を消した場合は、消えた商品が画面に戻る。削除は、消えた行に後から書き込めないので起きない。

### CurrentNoOverwrite（#435 の発見、#441）

`-workers 1`（幅優先で最短の反例）で TLC を直接動かしたときの出力（#442 の時点。`RefetchIfFetchApplied = FALSE` なので今も同じ）:

```
w1 = 自分の切り替え, w2 = 他の端末の切り替え（同じ商品を逆の値に。tgt = {1}）
  ToggleStart          先行反映し、Map に押した値を入れる                     base={}
  ToggleCommit         PATCH の w1 をコミット。応答はまだ                       db={w1}
  RemoteWrite          w2 をコミット                                            db={w1,w2}
  Deliver ×3           SUBSCRIBED・w1・w2 の通知で取得 1, 2, 3 を発行
  Read ×3              3 本とも {w1,w2} を読む
  Respond 1, 2, 3      順に反映。上書きで w2 が隠れる                            shown={w1}, lastApplied=3
  ToggleOk             pending = 3 > 3 は偽で取り直さない。replaceStockItem は w1 の行、
                       上書きも押した値。Map を消す                              shown={w1}, lastApplied=4
```

`useStockItems.ts` と照らすと：585 行目で Map に `!item.wantToBuy` が入り、593〜598 行目の PATCH がコミットされる。他の端末が同じ商品を `item.wantToBuy` に戻す。Realtime の通知ごとに `handleRealtimeChange`（489〜494 行目）が取得を発行し、`applyFetched`（211〜222 行目）は捨てずに反映するが、`withOptimisticWantToBuy`（196〜205 行目）が wantToBuy を Map の値にする。PATCH の応答で `applyLocal`（230〜248 行目）が走るが、進行中の取得は無いので `pending` は偽で、#415 の前は取り直さない。置き換えた行（w1 の時点）にも上書きがかかる。600 行目で Map を消したあとは、待っている通知も取得も無いので、画面は押した値、DB は他の端末の値のまま落ち着く。

今のコードでは、`Respond 1, 2, 3` で切り替えの記録の `fa` が TRUE になる（584 行目の `since` のあとに `applyFetched` が 3 回反映した）ので、`ToggleOk` で取り直す。取り直しは Map を消したあとに反映され、上書きが外れているので w2 が出る。

`applyLocal` が新しい書き込みを消さなくても起きる。取得の反映と切り替えの `applyLocal` のどちらの上書きも、ひとつだけでこの結果になる（下の「pass が自明でないこと」）。#413 の design.md は「他の端末が保留中に同じ商品を逆に切り替えた場合、PATCH の結果（最後に書いた方の値）で落ち着く」としているが、#415 の前は、他の端末の書き込みが PATCH のコミットより後のとき、最後に書いたのは他の端末なのに PATCH の結果で落ち着いていた。

### #435 の直し方（#441）

#415 の取り直し（応答を待つ間に取得が反映されていたら取り直す）で直った。#441 の順序では、他の端末の書き込み w2 を運んで上書きで隠した取得が、切り替えの `since` のあとに反映されているので、切り替えの成功で取り直す。一般には、上書きが隠す書き込み x（切り替えの書き込み t.w より後にコミットされ、その商品を押した値と逆にするもの。`Masked` の `x.id > t.w.id`）には x 自身の Realtime の通知があり、その取得（か、それを連番で捨てて代わる取り直し）は次のどれかになる：切り替えの応答を待つ間に反映される（`fa` で取り直す）、応答の時点で進行中（`pending` で取り直す）、切り替えが終わってから発行される（上書きが外れてから反映される）。x が取得でなく自分の変更の応答（同じ商品の保存などの `applyLocal` の Y。その行は x の want_to_buy を運ぶ）で画面に入り隠れる場合も、x の通知の取得は同じ 3 通りのどれかなので、切り替えの `fa` が FALSE のままでも落ち着く。モデルでは `Current` が pass し、`CurrentNoOverwrite` に `RefetchIfFetchApplied = TRUE` だけを入れた写しも pass した（2,888,065 状態）

#435 のレビューで比べた 3 案のうち、推奨だった (a)（切り替えが成功したら `pending` に関わらず必ず取り直す）は入れていない。#415 の取り直しと、隠れた書き込み自身の通知の取得で落ち着くので、切り替えのたびに GET を 1 回増やす必要が無い。(b)（上書きが隠したときだけ印を立てる）と (c)（`updatedAt` を比べる）を採らない理由は #441 に書いたとおり。

上書きが一時的に隠すことは残る（取り直しが届くまで）。次の 2 つも残る:
- 取り直しの反映が Map を消したあとになることは、通信の往復に頼る（上の「抽象化の前提」の「取り直しの反映は Map を消したあと」）
- `applyMutation` の古い表示中の分岐（#397）は、全件の取り直しを `await` して反映してから Map を消す。その取り直しや、待つ間に反映された取得が他の端末の新しい切り替えを運ぶと、上書きで隠れたまま落ち着きうる。この分岐はモデルに入れていない

### Incident338（#367 より前、Issue #338）

```
  Deliver      SUBSCRIBED の通知で取得 1 を発行
  Read(1)      {} を読む
  RemoteWrite  w1 をコミット
  Deliver      w1 の通知で取得 2 を発行
  Read(2)      {w1} を読む
  Respond(2)   反映                                  shown={w1}
  Respond(1)   古い応答も反映して上書きする            shown={}
```

古い取得の応答が、新しい取得の応答のあとに届いて上書きする。今のコードでは取得 1 は `fetchId < lastAppliedRef` で捨てられる。

### Incident389（#389 より前）

TLC の出力の一例:

```
  Deliver                  SUBSCRIBED の通知で取得 1 を発行
  ToggleStart              先行反映。base={}
  ToggleCommit             切り替え w1 をコミット                  db={w1}
  Deliver                  w1 の通知で取得 2 を発行
  Read(1), Read(2)         どちらも {w1} を読む
  Respond(2)               w1 が画面に出る                         shown={w1}, lastApplied=2
  ToggleFailCommitted      応答が失われ、クリック時の値に書き戻す     shown={}
  Respond(1)               連番で捨てられる
```

サーバーでは成功していた切り替えを、応答が失われたので書き戻すと、すでに画面に出ていた w1 が消える。待っている通知も取得も無いので、そのまま落ち着く。今のコードは書き戻しのあとに連番に乗せて取り直すので、サーバーの値に戻る。

### PerPathGuard（採らなかった案）

```
  Deliver                  SUBSCRIBED の通知で取得 1（realtime）
  Read(1)                  {} を読む
  ToggleStart, ToggleFailUncommitted
                           切り替えが失敗し、取得 2（toggle）を発行
  Respond(1)               反映
  Read(2)                  {} を読む
  RemoteWrite, Deliver     w1 をコミットし、取得 3（realtime）を発行
  Read(3), Respond(3)      {w1} を反映                       shown={w1}
  Respond(2)               toggle の種類で最後に反映した番号（0）より新しいので反映   shown={}
```

種類ごとの番号では、別の種類の、より古い取得の応答が上書きする。1 本の連番ならこの応答は捨てられる。

## pass が自明でないこと

モデルのコピーを一時ディレクトリで変えて確かめた（リポジトリには残していない）。

`CurrentNoOverwriteNoMask`（#435 より前の `CurrentNoOverwrite` と同じ状態空間。以下の多くは当時の `CurrentNoOverwrite` で確かめたもの）:

- 一時的な不変条件・action の性質が破れる（到達する）ことを確かめたもの：`applyLocal` のあとの取り直し（種類 `local` の取得がある）、切り替えの 3 通りの結果（`ToggleOk`、`ToggleFailUncommitted`、`ToggleFailCommitted`。応答が失われた切り替えの書き戻しが自分の書き込みを画面から消す手順も含む）、連番による破棄（読んだ取得を `Dropped` で捨てる `Respond`。捨てた応答の中身が画面と違う手順も含む）
- モデルを壊すと破れること（VIEW なし）：`applyLocal` が取り直さないようにすると `SettledShowsLatest` が破れる（`CurrentNoOverwriteNoMask` でも確かめ直した）。連番による破棄を無くすと破れる
- モデルを壊しても破れないこと（VIEW なし。性質が守っていないもの）：
  - `applyLocal` が連番を進めない（#371 の変更を戻す）。古い取得の応答が手元の反映を一時的に上書きしても、どの書き込みにも Realtime の通知が来て、そのあとの取得が落ち着く前に直すので、`SettledShowsLatest` は破れない。#371 が防いでいる一時的なちらつきは、この性質の範囲外
  - 捨てる規則を「`lastApplied` より古い」から「最後に発行した番号（`latest`）より古い」に変える。最新の取得の応答は必ず反映されるので、落ち着いた状態は一致する
- VIEW の前提「`pending` ⇔ 生きている取得がある」は、VIEW なしの `Current`（今のモデル）で不変条件として検査し、成り立つことを確かめた（3,188,862 状態）。#415 の取り直しも `pending` のときと同じく連番 `lastApplied + 1` で発行する
- 連番による破棄の規則（`Dropped`）を変えるときは `View` も合わせて見直す

楽観的な上書きが空回りしていないことは、fail の `CurrentNoOverwrite` を壊して確かめた（#442 の時点、VIEW なし）：
- `Respond` の上書き（`applyFetched`）だけを外すと、まだ破れる。切り替えの `applyLocal` の上書きが、取得で画面に出た w2 を隠す
- `ApplyLocal` の上書き（`applyLocal`）だけを外すと、まだ破れる。取得の反映が w2 を隠し、`applyLocal` は取り直さない
- 両方を外すと pass する（2,888,834 状態、15 秒。`tgt` の分だけ `CurrentNoOverwriteNoMask` より多い）。反例は上書きだけから来ている

`Current`（1 / 1 / 1、VIEW なし）:

- モデルを壊すと破れること：`Respond` で記録の `fa` を TRUE にしない（`Incident415` と同じ）。`fa` を `mutPending` だけ、または `toggles` だけ TRUE にしない（作成・保存・画像・削除と切り替えのどちらも `since` が要る。`toggles` の側は #441 の経路も守る）。取り直しの条件から `pending` を外して `RefetchIfFetchApplied /\ fa` だけにする（応答の時点で進行中の取得を捨てるので、#378 の取り直しは今も要る）。どれも `SettledShowsLatest` が破れる
- モデルを壊しても破れないこと：
  - 切り替えを `ToggleCommit`（コミット）から数える（`ToggleCommit` で `fa` を FALSE に戻す）。pass（3,199,708 状態）。コミットより前に反映された取得はコミットより前に `db` を読んでいるので、w より後の書き込みを運ばず、`applyLocal` が消しうる X にも、上書きが隠す書き込みにも入らない。コードはコミットの時刻を知らないので送る前から数えており、その分だけ取り直しが多い
  - 捨てた取得でも `fa` を TRUE にする。pass（3,177,470 状態）。取り直しが増えるだけ
  - 任意の `applyLocal` で取り直す（上の「抽象化の前提」の「送信とコミットが 1 ステップ」）。pass（3,724,145 状態）
  - #424 の `Kept` を外す（`applyLocal` が保留中の切り替えのコミット済みの書き込みも消しうる）。pass（3,192,156 状態）。消える場面では、その書き込みを画面に出した取得が応答を待つ間に反映されているので、取り直しが直す。`Kept` は落ち着く前の表示を守るもので、この性質の範囲外
