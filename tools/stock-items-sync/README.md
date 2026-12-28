# stock-items-sync: /stock-items の一覧と DB の同期モデル

/stock-items の一覧（`useStockItems.ts` の `items`）が、取り直し・手元への反映・Realtime の通知・買いたいの切り替えがどの順序で交互に起きても、処理が落ち着いたら DB と一致するかを、TLA+ でモデル化したもの（Issue #412、openspec change `stock-items-sync-tla` の design.md D1〜D6）。旧モデル（#318）を今のコードに合わせて作り直し、共通の検査基盤 `tools/tla/check.sh` に移した。

今のコード（`Current`）では性質が成り立つ。#415 で見つかった経路（自分の変更の応答を手元に反映すると、同じ商品へのより新しい書き込みが画面から消え、取り直しも起きない）は、openspec change `refetch-when-fetch-landed-during-mutation` で直した。応答を待つ間に取得が反映されていたら、応答を反映したあとに取り直す（定数 `RefetchIfFetchApplied`）。直す前の挙動は `Incident415` として fail を期待して残している（下の「反例」）。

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

`optimistic = {}` の側は、`Settled` が切り替えの応答待ちが無いことを含み、切り替えが終わると印を消すので、常に成り立つ。コードでは、取得の応答が先行反映した値を上書きすることもあるが、落ち着いた状態だけを見るのでモデルでは追わない。

## 設定と期待する判定

| 設定 | `Guard` | `RefetchAfterToggleFailure` | `OverwriteNewer` | `RefetchIfFetchApplied` | 他端末 / 変更 / 切り替え | 期待 |
|------|------|------|------|------|------|------|
| `Current` | shared | TRUE | TRUE | TRUE | 1 / 1 / 1 | pass（`TypeOK`、`SettledShowsLatest`） |
| `Incident415` | shared | TRUE | TRUE | FALSE | 1 / 1 / 1 | fail（`SettledShowsLatest`） |
| `CurrentNoOverwrite` | shared | TRUE | FALSE | FALSE | 1 / 1 / 1 | pass（`TypeOK`、`SettledShowsLatest`） |
| `Incident338` | none | TRUE | FALSE | TRUE | 1 / 0 / 0 | fail（`SettledShowsLatest`） |
| `Incident389` | shared | FALSE | FALSE | TRUE | 0 / 0 / 1 | fail（`SettledShowsLatest`） |
| `PerPathGuard` | perPath | TRUE | FALSE | TRUE | 1 / 0 / 1 | fail（`SettledShowsLatest`、採らなかった案） |

- `Current`：今のコード。`applyLocal` は応答の行で商品を置き換えるので、同じ商品のより新しい書き込みが一時的に消える（`OverwriteNewer = TRUE`）。そのより新しい書き込みを画面に出した取得は応答を待つ間に反映されているので、取り直して落ち着く
- `Incident415`：#415 を直す前。`applyLocal` は応答の時点で進行中の取得があるときだけ取り直す
- `CurrentNoOverwrite`：今のコードのうち、`applyLocal` が同じ商品のより新しい書き込みを消さないものとし、#415 の取り直しも外した設定。#415 の取り直しに頼らずに、他の経路（連番による破棄、`applyLocal` のあとの進行中の取得による取り直し、切り替え失敗後の取り直し）が壊れていないことを守る
- `Incident338`：#367 より前（Issue #338 の逆順の上書き）。取得の連番が無く、応答をすべて反映する。#367 より前には `applyLocal` も無い（変更のあとは取り直していた）ので、変更と切り替えは 0 にした
- `Incident389`：#389 より前（#378 のあと）。切り替えが失敗したとき、書き戻すだけで取り直さない
- `PerPathGuard`：取得の種類（realtime / local / toggle）ごとに、自分の種類で最後に反映した番号より古い応答だけを捨てる案

`Incident338`・`Incident389`・`PerPathGuard` の 3 設定は `OverwriteNewer = FALSE` にして、#415 の経路で先に破れないようにした。`RefetchIfFetchApplied` は今のコードと同じ TRUE にした。どれも今のコードから 1 か所だけ戻した設定としてそろえるためで、#415 の取り直しがあっても破れることを示す。`Incident338` には変更も切り替えも無く、`Incident389` と `PerPathGuard` の反例は切り替えの失敗（`ToggleFail*`）と取得の応答だけで `applyLocal` を通らないので、値は判定に効かない。TRUE と FALSE の両方を 1 ワーカーで回し、どちらも上の反例と同じ手順で破れることを確かめた。上限も、それぞれの理由で破れる最小にした（`expect.tsv` の fail は破れる性質を 1 つだけ書く規則で、TLC は最初の破れで止まる）。

CI の設定（VIEW なし）の状態数と時間は、手元の 10 コアで `Current` が 2,444,668 状態（11 秒）、`CurrentNoOverwrite` が 2,188,894 状態（6 秒）。`CurrentNoOverwrite` は記録の真偽 `fa`（下の対応表）を使わないが、変数としては持つので、#415 の前のモデル（2,138,335 状態）より少し増えた。fail の 4 設定は TLC が複数のワーカーで動き最初の破れで止まるので、状態数は実行ごとに変わる（`Incident415` が数万〜二十万ほど、他は数十〜数千で、どれも 1〜2 秒）。

CI の設定より上限を広げた `Current` も、VIEW（下の「抽象化の前提」）を付けて手元の 10 コアで pass した：他端末 2 / 変更 1 / 切り替え 1 で 3,492,316 状態（22 秒）、1 / 2 / 1 で 9,552,860 状態（1 分 24 秒）、1 / 1 / 2 で 56,173,251 状態（8 分 51 秒）。CI の上限（1 / 1 / 1）は VIEW を付けると 206,078 状態（1 秒）。CI では時間のかかるこれらを回さない。`CurrentNoOverwrite` は #415 の前のモデルで、2 / 1 / 1 が 3,002,864 状態（17 秒）、1 / 2 / 1 が 6,099,005 状態（41 秒）、1 / 1 / 2 が 44,409,234 状態（6 分）で pass した。VIEW を付けて回すには、モデルと設定を同じ一時ディレクトリに写し、設定に `VIEW View` の行を足して上限を変え、TLC を直接動かす。

```sh
d=$(mktemp -d) && cp tools/stock-items-sync/model/StockItemsSync.tla "$d/" &&
  { sed 's/MaxRemote = 1/MaxRemote = 2/' tools/stock-items-sync/model/Current.cfg; echo 'VIEW View'; } >"$d/Wide.cfg" &&
  mise exec java -- java -XX:+UseParallelGC -cp ~/.cache/pantry-panel-tla/tla2tools-1.7.4.jar tlc2.TLC \
    -workers auto -cleanup -metadir "$d/states" -config "$d/Wide.cfg" "$d/StockItemsSync.tla"
```

## action と実装の対応

行番号は `covered.tsv` のハッシュの時点のもの。#415 で足した部分（`appliedFetchCountRef`、`since`）は、`covered.tsv` を #435 の対応まで記録し直さないので、名前で示す。ハッシュの時点は #415 の前なので、今のコードの行番号とはずれている。#435 で記録し直す（rehash する）ときに、行番号もまとめて直す。

| action | 実装 | モデルでの扱い |
|--------|------|---------------|
| `Init` | `useStockItems.ts` の `useState(initialItems ?? [])`（103 行目）、メインの取得 effect が初回を飛ばす `consumedInitialItemsRef`（290〜297 行目）、`useStockItemsRealtime.ts` の SUBSCRIBED（49〜55 行目） | 一覧は DB と同じ（SSR の一覧）。最初の SUBSCRIBED の通知が 1 つ待っている |
| `RemoteWrite` | 他の端末の書き込み | `db` に書き込みを足し、Realtime の通知を 1 つ増やす |
| `MutationCommit` | `handleCreate`（476〜506 行目）、`handleSave`（508〜519 行目）、`handleConfirmDelete`（563〜580 行目）、`handleImageSelect`（594〜610 行目）の API 呼び出しがコミットされる。各ハンドラは最初の `await` の前に `since = appliedFetchCountRef.current` を取る | 応答までは画面が変わらないので、送信とコミットを 1 ステップにした。自分の書き込みにも Realtime の通知が来る。記録 `[w, fa]` を `fa = FALSE` で `mutPending` に入れる（下の「抽象化の前提」の「送信とコミットが 1 ステップ」） |
| `MutationResponse(m)` | 応答が届き `applyMutation(update, since)`（461〜474 行目）→ `applyLocal(groupId, update, since)`（199〜215 行目） | 下の `ApplyLocal(m.w, m.fa)` |
| `ApplyLocal(w, fa)` | `applyLocal` の `pending = latestFetchRef > lastAppliedRef`、`fetchAppliedSince = appliedFetchCountRef > since`、`lastAppliedRef = ++latestFetchRef`、`setItems(update)`、`pending \|\| fetchAppliedSince` なら取り直し。`update` は `stockItemsList.ts` の `addStockItem`（21 行目）/ `replaceStockItem`（25 行目）/ `removeStockItem` で、API の応答（`stock_item_pg.go` の `UPDATE ... RETURNING` の行全体）で商品を置き換える | 同期的なので 1 ステップ。`shown' = ((shown \ X) ∪ Y) ∪ {w}`。X は画面にある w より後の書き込みの部分集合（`OverwriteNewer = FALSE` なら空）、Y は画面に無い w より前の書き込みの部分集合。`pending \/ (RefetchIfFetchApplied /\ fa)` なら取り直す。取り直しはどちらの理由でも 1 本で、種類は `local` |
| `ToggleStart` | `handleToggleWantToBuy` の `since = appliedFetchCountRef.current` と先行反映（522〜526 行目） | 印 `optimistic` を付け、クリック時の一覧を `base` に残す。記録の `fa = FALSE`（PATCH を送る前から数える） |
| `ToggleCommit(t)` | PATCH がコミットされる | `db` に書き込みを足し、Realtime の通知を 1 つ増やす。`fa` はそのまま |
| `ToggleOk(t)` | 応答が届き `applyMutation(update, since)`（534 行目）→ `applyLocal` | 印を消して `ApplyLocal(t.w, t.fa)` |
| `ToggleFailUncommitted(t)` | PATCH がコミットされずに失敗し、catch（536〜552 行目） | 書き戻し（下）、`RefetchAfterToggleFailure` なら取り直し（種類 `toggle`）。catch は同期的なので 1 ステップ |
| `ToggleFailCommitted(t)` | PATCH はコミットされたが応答が失われ、catch | 同上 |
| `Deliver` | `useStockItemsRealtime.ts` の postgres_changes（44〜48 行目）と SUBSCRIBED（49〜55 行目）→ `handleRealtimeChange`（450〜455 行目） | 通知を 1 つ減らし、連番を振って取得を発行する（種類 `realtime`） |
| `Read(f)` | バックエンドの GET /api/stock-items（1 文の SELECT） | その時点の `db` を 1 ステップで読む |
| `Respond(f)` | `applyFetched`（183〜193 行目）の `fetchId < lastAppliedRef` なら捨てる、そうでなければ `lastAppliedRef = fetchId`、`appliedFetchCountRef += 1`、`setItems(data)` | `Guard` で捨てる規則を切り替える。反映したら `shown` を読んだ時点の `db` で置き換え、待っている記録（`mutPending` と `toggles` のすべて。切り替えは `"sent"` も含む）の `fa` を TRUE にする。捨てたときは `fa` を変えない |

`Guard` ごとの捨てる規則:
- `"shared"`（今のコード）：連番 < `lastApplied` なら捨てる。等しければ反映する
- `"none"`（#367 より前、Issue #338）：捨てない
- `"perPath"`：その取得の種類で最後に反映した番号より古ければ捨てる。`applyLocal` は `local` の種類の番号を進める。どのモードでも、`applyLocal` が連番を進めて `lastApplied` にし、`pending` なら取り直す動きは同じ

記録の真偽 `fa`：コードの `appliedFetchCountRef.current > since` に当たる。`since` は変更を送る前の `appliedFetchCountRef` で、`appliedFetchCountRef` は `applyFetched` が捨てずに反映した取得の数（自分の変更の反映 `applyLocal` と、捨てた取得は数えない）。モデルは数を持たず、記録を作ってから取得が 1 つでも反映されたかだけを持つ。

切り替えの書き戻し：コードは `item.wantToBuy`（クリック時の値）をその商品に書き戻す。集合で表すと、クリックのあとに画面に入った、その商品の want_to_buy を変える書き込み（自分の切り替え、他の端末の切り替え）が消え、クリック時に見えていて今は無いものが戻る。どれが同じ商品かは持たないので、`shown \ base` の任意の部分集合を消し、`base \ shown` の任意の部分集合を戻す。自分の作成・保存・画像・削除（種類 `mut`）は既存の商品の want_to_buy を変えないので除く。

## 抽象化の前提

- **書き込みの集合**：一覧は「反映済みの書き込みの集合」で、値は見ない。同じ商品への書き込みの上書き関係（`applyLocal` の置き換え、切り替えの書き戻し）は、上の X / Y の部分集合で広めに表す。広めに表すので、実際には起きない手順で反例が出ることはあっても、起きる手順を見落とすことはない。`applyLocal` を和集合 `shown ∪ {w}` にすると置き換えで消える手順が無くなり、#415 が隠れて `Current` が pass する（実際より狭いので、pass が安全側にならない）
- **GET は 1 文の SELECT**：取得はバックエンドで 1 回、原子的に `db` を読む（`backend/handler/stock_item.go` の `List`、`backend/repository/stock_item_pg.go`）。この前提しか使わないので、backend のファイルは `covered.tsv` に入れていない
- **取得は必ず応答する**：通信の失敗（`.catch(() => {})`）は入れない。失敗が続けば一致しないのは自明なため
- **すべての書き込みに Realtime の通知が来る**：購読が確立する前の書き込みは postgres_changes が届かず、そのために SUBSCRIBED の取り直しがある。モデルでは通知を取りこぼさないので、最初の SUBSCRIBED の取得は冗長になる（旧モデルと同じ）
- **送信とコミットが 1 ステップ**：`MutationCommit` は送信とコミットを 1 ステップにしているので、記録の `fa` はコミットのあとに反映された取得だけを数える。コードは送信の前に `since` を取るので、送信からコミットまでに反映された取得も数える。だからコードが取り直さないときはモデルも取り直さず、コードはモデルと同じかそれより多く取り直す。取り直しを増やしても落ち着いた状態の一致は崩れない（取り直しは連番に乗った 1 本の取得で、新しい書き込みを読むか、より新しい取得の反映のあとに捨てられるだけ）ので、モデルの pass はコードについても成り立つ。この「増やしても崩れない」は、`ApplyLocal` に任意の真偽 `r` を足して `pending \/ (RefetchIfFetchApplied /\ fa) \/ r` で取り直すようにした写しの `Current` が pass することで確かめた（2,868,130 状態）。切り替えは `ToggleStart`（PATCH を送る前）から数えるので、コードと同じ
- **自分の変更の失敗は入れない**：作成・保存・削除・画像の変更がコミットのあとに応答だけ失敗しても、コードは画面を変えず取り直さない。Realtime の通知が直すので、性質には関係しない
- **入れていないもの**（design.md の Non-Goals）：グループの切り替えと推測グループ（#319）、古い一覧（保存済み HTML）を表示している間の取り直し（`staleActiveRef`、online / 画面復帰、`applyMutation` の古い表示中の分岐）、401 / 403 による消去、トークン更新（#362 からトークンは ref で、取り直さない）
- **VIEW による状態の同一視**：`"shared"` のときだけ、捨てられることが決まった取得（連番 < `lastApplied`）の読んだ中身と、連番の絶対値を区別しない。生きている取得の順序と、捨てられる取得の数（読んだもの・まだ読んでいないもの）は区別する。`pending`（`latest > lastApplied`）は生きている取得があることと同じなので、これも保たれる。VIEW は連番による破棄を前提にするので、`"none"` と `"perPath"` では全変数で区別する。VIEW を付けると状態数は約 10 分の 1 になる（`CurrentNoOverwrite` で 2,138,335 → 176,868）が、破棄の規則が壊れても気づけない（`Dropped` の `"shared"` の行を常に偽にしても pass する）。そのため CI の設定は VIEW を使わず、VIEW は上限を広げて手元で回すときだけに使う
- **画像つきの作成は 1 つの書き込み**：`handleCreate` は作成と画像の更新で 2 回コミットするが、`applyLocal` は最後の応答（両方を含む行）で 1 回だけ反映する（488〜504 行目）。両方を含む行なので、1 つの書き込みとして表しても結果は変わらない
- **切り替え中の同じ商品の 2 回目のクリック**：#411（Issue #408）で、応答待ちの商品のトグルと削除は押せなくなった（`pendingToggleIdsRef` で同じ商品の 2 回目を弾く）。別の商品の切り替えは並行しうるが、`MaxToggles = 1` のモデルでは扱わない
- **自分の変更どうしの入れ替わり**（change `refetch-when-fetch-landed-during-mutation` の design D2）：同じ商品への自分の変更 2 つの応答が逆順に届き、遅れた応答が先の応答の書き込みを消す手順は、変更 + 切り替えが 2 以上で探索に入る。CI の `Current`（1 / 1 / 1）で変更と切り替えの組がどちらの順でも入る（取得が反映されていない `fa = FALSE` の記録の応答待ちに、後でコミットした自分の書き込みが応答で画面に出ている状態に到達することを、一時的な不変条件で確かめた）。変更どうしは上限を広げた 1 / 2 / 1 で入る。どちらも Realtime の通知か #415 の取り直しで落ち着くことを `Current` の pass が示す

## 反例

`check.sh` は TLC のログを一時ディレクトリに残し、最後の行に場所を出す。`<設定>.log` の `State N:` が反例の各手順。取得の `Read` と `Respond` は TLC のログでは `Next line ...` と表示されるので、`fetches` の `read` と `shown` の変化で読み分ける。w1、w2 は書き込みのコミット順。

### Incident415（#415 を直す前）

今の `Current` が pass する前は、`Current` がこの反例を出していた。TLC の出力の一例（取得の応答の順序は実行ごとに変わる）:

```
w1 = 自分の保存（mut）, w2 = 他の端末の書き込み（同じ商品）
  Deliver              SUBSCRIBED の通知で取得 1 を発行
  MutationCommit       w1 をコミット。応答はまだ                     db={w1}
  RemoteWrite          w2 をコミット                                 db={w1,w2}
  Deliver ×2           w1・w2 の通知で取得 2, 3 を発行
  Read ×3              3 本とも {w1,w2} を読む
  Respond 1, 2, 3      順に反映。w1 の記録の fa が TRUE になる       shown={w1,w2}, lastApplied=3
  MutationResponse(w1) pending = 3 > 3 は偽で取り直さない。replaceStockItem が w1 の時点の行で
                       商品を置き換え、w2 が消える                    shown={w1}, lastApplied=4
```

`Current`（`RefetchIfFetchApplied = TRUE`）では、最後の `MutationResponse(w1)` で w1 の記録の `fa` が TRUE なので取り直し、取り直しが {w1,w2} を読んで落ち着く。

別の実行では、取得 1 と 3 だけが反映され（lastApplied=3）、取得 2 が進行中のまま `MutationResponse(w1)` が起きる。取得 2 は進行中だが `latestFetchRef = lastAppliedRef = 3` なので `pending` は偽で、取り直さない。そのあと取得 2 は連番で捨てられ、同じ状態で落ち着く。

自分の保存（画像の変更、切り替えの成功、作成も同じ）の応答が、同じ商品への他の端末の書き込みとその Realtime の取り直しより遅れて届くと、他の端末の変更が画面から消えたまま落ち着く。応答の中身はサーバーでのコミット時点の行なのに、`pending` はクライアントが取得を発行した順序しか見ないため、w1 のあとにサーバーが読んだ取得がすでに反映されていても取り直さない。#415 の修正は、応答を待つ間に反映された取得（w1 のあとに読んだかもしれない取得）があれば取り直す。作成の直後に他の端末がその商品を消した場合は、消えた商品が画面に戻る。削除は、消えた行に後から書き込めないので起きない。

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

`CurrentNoOverwrite` について、モデルのコピーを一時ディレクトリで変えて確かめた（リポジトリには残していない。#415 の前のモデルでの結果）。

- 一時的な不変条件・action の性質が破れる（到達する）ことを確かめたもの：`applyLocal` のあとの取り直し（種類 `local` の取得がある）、切り替えの 3 通りの結果（`ToggleOk`、`ToggleFailUncommitted`、`ToggleFailCommitted`。応答が失われた切り替えの書き戻しが自分の書き込みを画面から消す手順も含む）、連番による破棄（読んだ取得を `Dropped` で捨てる `Respond`。捨てた応答の中身が画面と違う手順も含む）
- モデルを壊すと破れること（VIEW なし）：`applyLocal` が取り直さないようにすると `SettledShowsLatest` が破れる。連番による破棄を無くすと破れる
- モデルを壊しても破れないこと（VIEW なし。性質が守っていないもの）：
  - `applyLocal` が連番を進めない（#371 の変更を戻す）。古い取得の応答が手元の反映を一時的に上書きしても、どの書き込みにも Realtime の通知が来て、そのあとの取得が落ち着く前に直すので、`SettledShowsLatest` は破れない。#371 が防いでいる一時的なちらつきは、この性質の範囲外
  - 捨てる規則を「`lastApplied` より古い」から「最後に発行した番号（`latest`）より古い」に変える。最新の取得の応答は必ず反映されるので、落ち着いた状態は一致する
- VIEW の前提「`pending` ⇔ 生きている取得がある」は、VIEW なしの `CurrentNoOverwrite` で不変条件として検査し、成り立つことを確かめた。#415 の取り直しも `pending` のときと同じく連番 `lastApplied + 1` で発行するので、VIEW なしの `Current` でも成り立つ（2,444,668 状態）

`Current`（1 / 1 / 1、VIEW なし）についても、写しで変えて確かめた。

- モデルを壊すと破れること：`Respond` で記録の `fa` を TRUE にしない（`Incident415` と同じ）。`fa` を `mutPending` だけ、または `toggles` だけ TRUE にしない（作成・保存・画像・削除と切り替えのどちらも `since` が要る）。取り直しの条件から `pending` を外して `RefetchIfFetchApplied /\ fa` だけにする（応答の時点で進行中の取得を捨てるので、#378 の取り直しは今も要る）。どれも `SettledShowsLatest` が破れる
- モデルを壊しても破れないこと：
  - 切り替えを `ToggleCommit`（コミット）から数える（`ToggleCommit` で `fa` を FALSE に戻す）。コミットより前に反映された取得はコミットより前に `db` を読んでいるので、w より後の書き込みを運ばず、`applyLocal` が消しうる X に入らない。コードはコミットの時刻を知らないので送る前から数えており、その分だけ取り直しが多い
  - 捨てた取得でも `fa` を TRUE にする。取り直しが増えるだけ
  - 任意の `applyLocal` で取り直す（上の「抽象化の前提」の「送信とコミットが 1 ステップ」）
- 連番による破棄の規則（`Dropped`）を変えるときは `View` も合わせて見直す
