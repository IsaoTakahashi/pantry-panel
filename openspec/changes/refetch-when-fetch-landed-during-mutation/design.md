## Context

- `applyLocal(groupId, update)` は変更の応答を手元の一覧に反映する。通し番号を 1 つ進め（`lastAppliedRef = ++latestFetchRef`）、応答の時点で進行中の取得（`latestFetchRef > lastAppliedRef`）があったときだけ、そのあとに取り直す（#371、#378）
- 応答の行はサーバーが `RETURNING` で返す、自分の書き込みの時点の行全体。`replaceStockItem`・`addStockItem` はその行で商品を置き換える
- 応答を待つ間に、Realtime の通知による取得が他の端末の書き込みを読んで反映されると、遅れて届いた応答がその書き込みを画面から消す。進行中の取得はもう無いので、取り直しも起きない（Issue #415）
- `stock-items-sync` モデルの `Current`（`OverwriteNewer = TRUE`）がこの反例を出す。`applyLocal` が同じ商品のより新しい書き込みを消すことは `X ⊆ {x ∈ shown : x.id > w.id}` で広めに表している
- 古い一覧の表示中の変更（`applyMutation` の古い表示中の分岐、#397）は、応答を反映したあと常に取り直す
- #435（#442）でモデルに楽観的な上書き（`withOptimisticWantToBuy`）が入り、別の発見が出た。切り替えの保留中に他の端末が同じ商品をあとから切り替えると、取得の反映と切り替えの `applyLocal` が押した値で上書きしてその書き込みを隠し、取り直しも起きない（Issue #441）

## Goals / Non-Goals

**Goals:**
- 応答を待つ間に反映された取得が運んだ書き込みを、遅れて届いた応答が消したままにしない
- 取得と重ならない変更では取り直しを増やさない（#371 の保証）

**Non-Goals:**
- 応答で置き換えた直後の一瞬の表示（取り直しが届くまで、他の端末の変更が消えて見える）をなくすこと
- 取り直しが圏外で失敗したときに直すこと（今の進行中の取得による取り直しと同じく、次の通知か再読み込みで直る）
- 古い一覧の表示中の切り替えで、上書きが他の端末の切り替えを隠すこと（D4 の残り）

## Decisions

### D1: 応答を待つ間に取得が反映されていたら、反映のあとに取り直す

- 取得の反映の数を数える ref（`appliedFetchCountRef`）を置く。`applyFetched` で、グループと番号の確認を通って反映したときだけ 1 増やす。古い表示中の取得（`applyMutation` の古い表示中の分岐、`handleStaleRejection` の取り直し）も `applyFetched` を通るので数える
- 5 つの変更ハンドラ（作成・保存・画像の変更・買いたいの切り替え・削除）は、最初の `await` より前に `const since = appliedFetchCountRef.current` を取る。切り替えでは楽観的な `setItems` と PATCH より前、画像付きの作成では作成 API より前
- `applyMutation(update, since)` → `applyLocal(groupId, update, since)`。取り直すのは `pending || appliedFetchCountRef.current > since` のとき。取り直しは今の `pending` のときと同じ（新しい番号で取り、成功なら `applyFetched`、失敗は捨てる）
- 古い表示中の分岐は常に取り直すので `since` を使わない

取り直しが読むのは自分の書き込みのコミットより後なので、他の端末の書き込みも自分の書き込みも含む。待つ間に反映された取得が無ければ、画面にある書き込みは送る前に反映した取得か自分の変更のものだけで、送る前に反映した取得は自分の書き込みより前に読んでいる。

**ほかの案:**
- 毎回取り直す（Issue の案 A）: 変更のたびに全件取得が増え、#371 で減らした分が戻る
- 行の `updatedAt` を比べ、手元より古い応答では置き換えない（Issue の案 B）: サーバーの `updated_at = NOW()` はトランザクションの開始時刻で、同じ行への書き込みでもコミット順と一致しないことがある（`clock_timestamp()` に変える必要がある）。作成のあとに他の端末が消した場合は行が無く比べられない
- 送る前の通し番号と比べる: 自分の変更の反映（`applyLocal`）も番号を進めるので、続けて切り替えるだけで取り直しが増える。数えるのを取得の反映だけにする
- 取り直しの判定を商品ごとにする（同じ商品の書き込みを運んだ取得だけ数える）: 取得の結果から「同じ商品が変わったか」を判定する必要があり、値の比較になる。取得と応答が重なること自体まれなので、取得が 1 つでも反映されたら取り直す

### D2: 自分の変更どうしの入れ替わりは数えない

同じ商品への自分の変更 2 つ（例：保存と買いたいの切り替え）の応答が逆順に届くと、遅れた応答が先の応答の書き込みを消す。どちらの書き込みにも Realtime の通知が来るので、その取得がまだなら後で直り、反映済みなら D1 で取り直す。モデルで確かめる（D3）。

### D3: モデルに同じ判定を加える

- 定数 `RefetchIfFetchApplied`（TRUE が修正後）を加える。`mutPending` と `toggles` の各記録に、送ってから取得が反映されたかを持たせる。`Respond(f)` で捨てられずに反映したとき、そのとき待っている記録をすべて TRUE にする。`ApplyLocal(w)` は `pending \/ (RefetchIfFetchApplied /\ 記録が TRUE)` で取り直す
- 変更はモデルでは送信とコミットが 1 つのステップ（`MutationCommit`）。コードは送信の前に数を取るので、コードが取り直す場合はモデルが取り直す場合を含む。取り直しが増えても正しさは崩れないので、モデルの pass はコードについても成り立つ。切り替えは `ToggleStart`（送信の前）から数える
- `Current` は `OverwriteNewer = TRUE`、`RefetchIfFetchApplied = TRUE` で pass を期待する（置き換えで一瞬消える挙動はそのまま表す）
- 今の挙動（`RefetchIfFetchApplied = FALSE`）は `Incident415.cfg` として fail（`SettledShowsLatest`）を期待して残す
- `CurrentNoOverwrite` と `CurrentNoOverwriteNoMask`（#442）は `RefetchIfFetchApplied = FALSE` にして、#442 の意味（取り直しなし）のまま残す。`CurrentNoOverwrite` は #435 の発見を示して fail、`CurrentNoOverwriteNoMask` は #415 の取り直しに頼らずに他の経路が成り立つことを守って pass。`RefetchIfFetchApplied` を加えても、ほかの fail の 3 設定が同じ理由で破れることを確かめる
- README の表、反例、抽象化の前提、コードとの対応を書き直す

### D4: #441 も同じ取り直しで直る

#441 の順序（切り替えの PATCH がコミット → 他の端末が同じ商品を戻す → その Realtime の取得が反映され、上書きで隠れる → PATCH の応答で `applyLocal`）では、隠す取得は切り替えの `since` のあとに反映されているので、D1 の条件で取り直す。取り直しの応答は通信を待つので、`handleToggleWantToBuy` が `await applyMutation` のあとに `optimisticWantToBuyRef` から消したあとで `applyFetched` → `withOptimisticWantToBuy` を通り、他の端末の値が出る。

#441 の推奨（切り替えの成功のたびに取り直す）にしなくても足りる。上書きが隠すのは切り替えの書き込みより後にコミットされた書き込み x だけ（それより前の書き込みは PATCH が上書きする）で、x には x 自身の Realtime の通知がある。その取得（か、それを捨てて代わる取り直し）は、切り替えの応答を待つ間に反映されれば D1 で取り直しを起こし、応答の時点で進行中なら `pending` で取り直しを起こし、切り替えが終わってから発行されれば上書きが外れてから反映される。x が同じ商品への自分の変更（保存など）の応答の行で画面に入って隠れる場合も同じ。モデルでは `Current` が pass し、`CurrentNoOverwrite` に `RefetchIfFetchApplied = TRUE` だけを入れた写しも pass する。

残り:
- 取り直しの応答が Map から消したあとに届くことは、通信の往復（`fetch` の応答はタスクで届く）に頼る。すでに解決した Promise を返す `fetchStockItems` では、`await applyMutation` の続きより先に `applyFetched` が走り、押した値で隠れる（テストの I-1 は取り直しを deferred にしている）
- 古い一覧の表示中の分岐（#397）は、全件の取り直しを `await` して反映してから Map を消す。その取り直しや、待つ間に反映された取得が他の端末の切り替えを運ぶと、上書きで隠れたまま落ち着きうる。この分岐はモデルに入っておらず（README の「入れていないもの」）、この change では直さない（Issue #444）。成功時に `await applyMutation` の前に Map から消す案は、古い表示中に取り直しの完了まで押した後の値を守る #413 の保証（マウント時の取得が押す前の値を運ぶ）を壊すので採らない

## Risks / Trade-offs

- 取得と応答が重なると全件の取得が 1 回増える。重なるのは、応答を待つ間に Realtime の通知による取得が反映されたときだけ。自分の書き込みの通知による取得が応答より先に反映されることもあるが、通知のあとに GET の往復が要るので多くない
- 取り直しが届くまでの間、他の端末の変更が一瞬消えて見える
- 取り直しが圏外で失敗すると、次の通知か再読み込みまで直らない（今の `pending` の取り直しと同じ）
- `applyFetched` が数を増やすので、`applyFetched` を通らずに `items` を置き換える経路を後で足すと、その経路は数えられない
