# wanttobuy-delete: want to buy の確認と DELETE の競合モデル

`DELETE /api/stock-items/:id` と `PATCH /api/stock-items/:id`（`wantToBuy`）が同じ商品に並行して届いたときの動きを、TLA+ でモデル化したもの（Issue #339、openspec change `wanttobuy-delete-tla` の design.md D2〜D6、`delete-wanttobuy-race-fix` の D4）。1 つの商品の行と、複数の DELETE・PATCH のリクエストを、Postgres の SQL 文の単位で交互に実行する。

#339 で見つかった 2 つの穴（want to buy の商品が消える、並行する DELETE が 500 を返す）は、#405 で条件つき DELETE（案 A）を採って直した。今のコードは `Current` で、修正前のコードは `Incident339`、`Incident339DoubleDelete` として fail を期待する設定で残している。

```sh
tools/tla/check.sh tools/wanttobuy-delete            # 全設定を検査し、expect.tsv と照合する
tools/tla/check.sh --rehash tools/wanttobuy-delete   # 実装と照合し直したあと、covered.tsv のハッシュを更新する
```

終了コードは 0（期待どおり）、1（判定が期待と違う）、2（判定は期待どおりだが、covered.tsv の実装ファイルが変わった）、3（検査を実行できない）。2 が出たら、変わったファイルを下の対応表と見比べ、モデルを直すか、直す必要がないと確かめてから `--rehash` する。`backend/handler/stock_item.go` には他のハンドラもあるので、`Delete` と `Update` に関係のない変更でも 2 になる。

## 性質

| 性質 | 種類 | 意味 |
|------|------|------|
| `TypeOK` | 不変条件 | 変数の型 |
| `NoWantedDeleted` | 不変条件 | `want_to_buy = true` の行を、どの DELETE も削除しない（ゴースト変数 `deletedWanted` が偽のまま） |
| `NoRaceServerError` | 不変条件 | DELETE の応答が 500 にならない |
| `LockSound` | 不変条件 | 行ロックを持つ DELETE は `locked`・`checked`・`deleted` のどれかの段階にいる。ロックを持つあいだに行が消えていれば、持ち主は `deleted` の段階にいる（ロックの扱いの健全性。行ロックを使う `FixSelectForUpdate` でだけ検査する） |
| `EventuallyResponds` | 時相 | すべての DELETE と PATCH がいずれ応答する |

`EventuallyResponds` は、各リクエストの action（`DeleteStep(d)`、`Patch(p)`）に弱公平性を置いて検査する。全リクエストが応答すると有効な action が無くなるので、cfg は `CHECK_DEADLOCK FALSE` にしている。ロック待ちが解けないリクエストは、この性質の破れとして出る。弱公平性で足りるのは、各 DELETE が行ロックを取るのが高々 1 回だからで、他の DELETE が応答し終えればロックは空いたままになる（DELETE を 3 つにしても成り立つことを確かめた）。ロックを取り直す DELETE（再試行のループなど）を入れるなら、ロックを取れないまま待たされ続けうるので、`DeleteStep` に強公平性が要る。

## 設定と期待する判定

| 設定 | `Mode` | `Deletes` | `Patches` | 検査する性質 | 期待 |
|------|------|------|------|------|------|
| `Current` | conditional | {d1, d2} | {p1, p2} | `TypeOK`、`NoWantedDeleted`、`NoRaceServerError`、`EventuallyResponds` | pass |
| `Incident339` | current | {d1} | {p1} | `TypeOK`、`NoWantedDeleted` | fail（`NoWantedDeleted`） |
| `Incident339DoubleDelete` | current | {d1, d2} | {} | `TypeOK`、`NoRaceServerError` | fail（`NoRaceServerError`） |
| `FixSelectForUpdate` | forUpdate | {d1, d2} | {p1, p2} | `TypeOK`、`NoWantedDeleted`、`NoRaceServerError`、`LockSound`、`EventuallyResponds` | pass（#405 で採らなかった案） |

`Current` は #405 の修正後のコード、`Incident339` と `Incident339DoubleDelete` は修正前のコード（#339 で見つけた穴）を表す。`expect.tsv` の fail は破れる性質を 1 つだけ書く規則なので（TLC は最初の破れで止まる）、修正前の 2 つの穴を別の設定に分けた。`Incident339` はリクエストを 1 つずつにして反例を最短にし、`Incident339DoubleDelete` は PATCH を無くして、`want_to_buy` の穴が先に出ないようにした。

行の初期状態は「ある」で、`want_to_buy` は TRUE と FALSE の両方から始める。PATCH が書き込む値も、リクエストごとに TRUE と FALSE の両方を試す。状態数は `Current` が 350、`Incident339` が 20、`Incident339DoubleDelete` が 16、`FixSelectForUpdate` が 358 で、どれも 1 秒ほどで終わる。

## action と実装の対応

| action | 実装 | モデルでの扱い |
|--------|------|---------------|
| `CondDelete(d)`（conditional、今のコード） | `backend/handler/stock_item.go` の `Delete` の `h.repo.DeleteUnlessWantToBuy`（160 行目付近）、`backend/repository/stock_item_pg.go` の `DeleteUnlessWantToBuy` の 1 文目（`DELETE FROM stock_items WHERE id = $1 AND group_id = $2 AND want_to_buy = false`、71 行目付近） | `want_to_buy = false` の行があるときだけ削除して 204。0 行なら読み直し（`zero`）へ進む。ハンドラは `Get` を呼ばない |
| `ReRead(d)`（conditional、今のコード） | `stock_item_pg.go` の `DeleteUnlessWantToBuy` の 2 文目（`SELECT EXISTS(SELECT 1 FROM stock_items WHERE id = $1 AND group_id = $2)`、82 行目付近）。行が無ければ `pgx.ErrNoRows`、あれば `ErrWantToBuy`。ハンドラはそれぞれを 404、409 にする（161〜166 行目付近） | 行が無ければ 404、あれば 409。読み直したときの `want_to_buy` は見ない。`CondDelete` とは別の action なので、あいだに PATCH や別の DELETE が入る順序も検査する |
| `Get(d)`（current、#405 の修正前） | 修正前のハンドラの `h.repo.Get` と `item.WantToBuy` の確認、`stock_item_pg.go` の `Get`（`SELECT ... WHERE id = $1 AND group_id = $2`） | 行が無ければ 404、`want_to_buy` なら 409。どちらでもなければ削除へ進む。ロックは取らない |
| `Delete(d)`（current、#405 の修正前） | 修正前のハンドラの `h.repo.Delete` と、`repo.Delete`（`DELETE FROM stock_items WHERE id = $1 AND group_id = $2`、0 行なら `pgx.ErrNoRows`）。#405 で両方とも無くなった | 行があれば削除して 204。0 行なら、ハンドラが `repo.Delete` のエラーをすべて 500 にしていたので 500 |
| `Lock(d)`（forUpdate） | 採らなかった案。`BEGIN` と `SELECT ... FOR UPDATE` | 他のトランザクションがロックを持つあいだは実行できない（待つ）。行が無ければ 404 で終わり、ロックは持たない。あればロックを取り、読んだ `want_to_buy` を `seen` に残す |
| `Check(d)`（forUpdate） | 採らなかった案。読んだ値の確認 | `want_to_buy` なら 409 を返し、`COMMIT`（または `ROLLBACK`）でロックを放す |
| `LockedDelete(d)`（forUpdate） | 採らなかった案。トランザクションの中の `DELETE ... WHERE id = $1 AND group_id = $2` | 行を削除する。ロックを持っているので行は必ずある（0 行なら 500 にするが、到達しない） |
| `Commit(d)`（forUpdate） | 採らなかった案。`COMMIT` | ロックを放し、204 を返す |
| `Patch(p)` | `stock_item.go` の `Update`（`h.repo.Update`、0 行なら 404）、`stock_item_pg.go` の `Update`（`UPDATE ... SET want_to_buy = COALESCE($5, want_to_buy) ... RETURNING`） | DELETE のトランザクションがロックを持つあいだは実行できない。行があれば `want_to_buy` を書き換えて 200、無ければ 404 |

モデルに入れていないもの:
- 名前・カテゴリ・画像の更新と、名前の重複（23505 → 409）。`want_to_buy` 以外の列は性質に関係しない。PATCH は常に `wantToBuy` を送るものとした
- 認証、ID の形式、`group_id` の一致。全リクエストが同じグループの同じ商品を指すものとした
- `repo.DeleteUnlessWantToBuy` や `repo.Update` の、競合以外の理由によるエラー（接続断など）の 500
- グループ削除（`group_pg.go` の `DELETE FROM stock_items WHERE group_id = $1`）

## Postgres の意味論の前提（design.md D3）

- **1 つの文は原子的**: 今のコードの文はどれも `pgxpool` の上でトランザクションを張らずに実行される（autocommit）。autocommit の文はそれ自体が 1 つのトランザクションなので、他のトランザクションからは、文の前か後の状態しか見えない。そこで 1 つの SQL 文を 1 つの action にした
- **READ COMMITTED の「待って評価し直す」は 1 つの action にまとめる**: 1 文の `UPDATE` や `DELETE` が、別のトランザクションが更新中の行に当たると、Postgres は相手の終了を待ち、コミット後の最新の行で `WHERE` を評価し直す。相手が行を消していれば 0 行になる。PATCH の `UPDATE` と、current・conditional の `DELETE` はどれも 1 文なので、この動きを「最新のコミット済みの行で `WHERE` を評価する」1 つの action とした。conditional の読み直しの `SELECT EXISTS` も 1 文で、文の開始時のコミット済みの状態を読むので 1 つの action になる
- **行ロックを明示するのは forUpdate だけ**: forUpdate では DELETE が複数の文にまたがるトランザクションになるので、`lockedBy` で行ロックを表す。ロックを持つあいだは、PATCH の `UPDATE` も別の DELETE の `SELECT ... FOR UPDATE` も実行できない。ロックの持ち主がコミットするまでの削除は、他のトランザクションには見えないはずだが、モデルでは `LockedDelete` の時点で `exists` を偽にしている。その行に触れる他の action はロックで止まっているので、見え方の違いは結果に影響しない
- ロックを取るのは 1 行だけなので、デッドロックは起きない。`EventuallyResponds` がそれを確かめる

## 反例の読み方

`check.sh` は TLC のログを一時ディレクトリに残し、最後の行に場所を出す。`<設定>.log` の `State N: <action 名 ...>` が反例の各手順で、その下に変数の値が並ぶ。見る変数は `exists`、`wtb`、`pc`、`resp`、`patchResp`、`deletedWanted`。TLC は複数のワーカーで動くので、下の要約の d1 と d2 は、実行によって入れ替わることがある。反例が出るのは、修正前のコードを表す 2 つの設定だけ。

### Incident339（#405 の修正前）

```
exists=TRUE, wtb=FALSE, p1 は wantToBuy=true を送る
  Get(d1)      want_to_buy = false を読む                 pc[d1]=got
  Patch(p1)    want_to_buy = true をコミット              wtb=TRUE, patchResp[p1]=200
  Delete(d1)   WHERE id だけの DELETE が行を消す           resp[d1]=204, deletedWanted=TRUE
```

確認（`Get`）と削除（`Delete`）のあいだに、別の端末の PATCH が `want_to_buy = true` をコミットすると、want to buy の商品が消えていた。今のコードでは、削除の文そのものが `want_to_buy = false` を条件にするので、この順序でも行は残り 409 になる。

### Incident339DoubleDelete（#405 の修正前）

```
exists=TRUE, wtb=FALSE
  Get(d2)      want_to_buy = false を読む                 pc[d2]=got
  Get(d1)      want_to_buy = false を読む                 pc[d1]=got
  Delete(d1)   行を消す                                   resp[d1]=204
  Delete(d2)   0 行（pgx.ErrNoRows）                      resp[d2]=500
```

同じ商品を 2 つの端末で同時に削除すると、後の方が 500 を返していた。データは壊れないが、利用者にはエラーに見える。今のコードでは、後の方は 0 行の削除のあと読み直しで行が無いことを知り、404 を返す。

## 修正案の比較（#405 で案 A を採った）

#339 の時点では、どちらの修正案も `NoWantedDeleted`、`NoRaceServerError`、`EventuallyResponds` を満たすことを確かめた。#405 では変更が小さく、ロックを持たない条件つき DELETE（案 A）を採り、今のコード（`Current`）になった。行ロック（案 B）は `FixSelectForUpdate` として比較のために残している。

| | 条件つき DELETE（案 A、今のコード、`Current`） | 行ロック（案 B、採らなかった、`FixSelectForUpdate`） |
|---|---|---|
| 変更の大きさ | 削除の SQL に `AND want_to_buy = false` を足し、0 行のときに読み直して応答を決める。ハンドラの `Get` は無くした | `repo` にトランザクションの関数を足し、ハンドラの `Get` → 確認 → `Delete` をその中に移す |
| 守り方 | 削除の文が、その瞬間の行で `want_to_buy` を確かめる。`Get` の結果に頼らない | 確認から削除まで行ロックで PATCH を止める |
| 0 行のとき | 別の文で読み直し、行が無ければ 404、あれば 409。読み直しまでに PATCH が `want_to_buy` を true から false に戻していても 409 にする（データは消えない）。モデルでは条件つき削除と読み直しを別の action にしてあるので、あいだに PATCH や別の DELETE が入る順序も検査され、500 にならないことを確かめている | ロックを待った後の `SELECT ... FOR UPDATE` が 0 行を返すので、自然に 404 になる |
| 並行性 | ロックを持たない。DELETE と PATCH は待たない | DELETE のトランザクションのあいだ、同じ商品への PATCH と DELETE が待つ（1 行だけなので短い） |
| 実装上の注意 | 読み直しの `SELECT EXISTS` にも `group_id` の条件を付ける（無いと他のグループの行の存在に反応して 409 を返す） | トランザクションの `ROLLBACK` を、すべてのエラー経路で確実に行う |

pass が自明でないことは、一時的にモデルを壊したり不変条件を足したりして確かめた。

- `Current`：削除の条件から `~wtb` を外すと `NoWantedDeleted` が破れ、読み直しで行があるときに 500 を返すと `NoRaceServerError` が破れる。一時的な不変条件で、読み直しに行がある状態（409）と無い状態（404）の両方で到達すること、読み直しの前に PATCH が `want_to_buy = false` に戻した状態や、別の DELETE が行を消した状態でも到達することを確かめた
- `FixSelectForUpdate`：一時的に不変条件「DELETE が 204 を返さない」を足すと TLC が破れる（204 まで到達する）。ロックを待った `SELECT ... FOR UPDATE` が、相手の削除とコミットの後に 404 で終わる手順もある
