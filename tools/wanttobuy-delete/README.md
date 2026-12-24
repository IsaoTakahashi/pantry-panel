# wanttobuy-delete: want to buy の確認と DELETE の競合モデル

`DELETE /api/stock-items/:id` と `PATCH /api/stock-items/:id`（`wantToBuy`）が同じ商品に並行して届いたときの動きを、TLA+ でモデル化したもの（Issue #339、openspec change `wanttobuy-delete-tla` の design.md D2〜D6）。1 つの商品の行と、複数の DELETE・PATCH のリクエストを、Postgres の SQL 文の単位で交互に実行する。

修正 Issue: #405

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
| `LockSound` | 不変条件 | 行ロックを持つ DELETE は `locked`・`checked`・`deleted` のどれかの段階にいる。ロックを持つあいだに行が消えていれば、持ち主は `deleted` の段階にいる（ロックの扱いの健全性。修正案の 2 設定で検査する） |
| `EventuallyResponds` | 時相 | すべての DELETE と PATCH がいずれ応答する |

`EventuallyResponds` は、各リクエストの action（`DeleteStep(d)`、`Patch(p)`）に弱公平性を置いて検査する。全リクエストが応答すると有効な action が無くなるので、cfg は `CHECK_DEADLOCK FALSE` にしている。ロック待ちが解けないリクエストは、この性質の破れとして出る。弱公平性で足りるのは、各 DELETE が行ロックを取るのが高々 1 回だからで、他の DELETE が応答し終えればロックは空いたままになる（DELETE を 3 つにしても成り立つことを確かめた）。ロックを取り直す DELETE（再試行のループなど）を入れるなら、ロックを取れないまま待たされ続けうるので、`DeleteStep` に強公平性が要る。

## 設定と期待する判定

| 設定 | `Mode` | `Deletes` | `Patches` | 検査する性質 | 期待 |
|------|------|------|------|------|------|
| `Current` | current | {d1} | {p1} | `TypeOK`、`NoWantedDeleted` | fail（`NoWantedDeleted`） |
| `CurrentDoubleDelete` | current | {d1, d2} | {} | `TypeOK`、`NoRaceServerError` | fail（`NoRaceServerError`） |
| `FixConditionalDelete` | conditional | {d1, d2} | {p1, p2} | `TypeOK`、`NoWantedDeleted`、`NoRaceServerError`、`LockSound`、`EventuallyResponds` | pass |
| `FixSelectForUpdate` | forUpdate | {d1, d2} | {p1, p2} | 同上 | pass |

`expect.tsv` の fail は破れる性質を 1 つだけ書く規則なので（TLC は最初の破れで止まる）、今のコードの 2 つの穴を別の設定に分けた。`Current` はリクエストを 1 つずつにして反例を最短にし、`CurrentDoubleDelete` は PATCH を無くして、`want_to_buy` の穴が先に出ないようにした。

行の初期状態は「ある」で、`want_to_buy` は TRUE と FALSE の両方から始める。PATCH が書き込む値も、リクエストごとに TRUE と FALSE の両方を試す。状態数は `Current` が 20、`CurrentDoubleDelete` が 16、`FixConditionalDelete` が 342、`FixSelectForUpdate` が 358 で、どれも 1 秒ほどで終わる。

## action と実装の対応

| action | 実装 | モデルでの扱い |
|--------|------|---------------|
| `Get(d)`（current、conditional） | `backend/handler/stock_item.go` の `Delete` の `h.repo.Get`（160 行目付近）と `item.WantToBuy` の確認（168 行目付近）、`backend/repository/stock_item_pg.go` の `Get`（`SELECT ... WHERE id = $1 AND group_id = $2`） | 行が無ければ 404、`want_to_buy` なら 409。どちらでもなければ削除へ進む。ロックは取らない |
| `Delete(d)`（current） | `stock_item.go` の `h.repo.Delete`（172 行目付近）、`stock_item_pg.go` の `Delete`（`DELETE FROM stock_items WHERE id = $1 AND group_id = $2`、0 行なら `pgx.ErrNoRows`） | 行があれば削除して 204。0 行なら、ハンドラが `repo.Delete` のエラーをすべて 500 にするので 500 |
| `Delete(d)`（conditional） | 修正案。`DELETE ... AND want_to_buy = false` | `want_to_buy = false` の行があるときだけ削除して 204。0 行なら、行が無ければ 404、あれば 409 |
| `Lock(d)`（forUpdate） | 修正案。`BEGIN` と `SELECT ... FOR UPDATE` | 他のトランザクションがロックを持つあいだは実行できない（待つ）。行が無ければ 404 で終わり、ロックは持たない。あればロックを取り、読んだ `want_to_buy` を `seen` に残す |
| `Check(d)`（forUpdate） | 修正案。読んだ値の確認 | `want_to_buy` なら 409 を返し、`COMMIT`（または `ROLLBACK`）でロックを放す |
| `LockedDelete(d)`（forUpdate） | 修正案。トランザクションの中の `DELETE ... WHERE id = $1 AND group_id = $2` | 行を削除する。ロックを持っているので行は必ずある（0 行なら今と同じく 500 にするが、到達しない） |
| `Commit(d)`（forUpdate） | 修正案。`COMMIT` | ロックを放し、204 を返す |
| `Patch(p)` | `stock_item.go` の `Update`（`h.repo.Update`、0 行なら 404）、`stock_item_pg.go` の `Update`（`UPDATE ... SET want_to_buy = COALESCE($5, want_to_buy) ... RETURNING`） | DELETE のトランザクションがロックを持つあいだは実行できない。行があれば `want_to_buy` を書き換えて 200、無ければ 404 |

モデルに入れていないもの:
- 名前・カテゴリ・画像の更新と、名前の重複（23505 → 409）。`want_to_buy` 以外の列は性質に関係しない。PATCH は常に `wantToBuy` を送るものとした
- 認証、ID の形式、`group_id` の一致。全リクエストが同じグループの同じ商品を指すものとした
- `repo.Get` や `repo.Delete` の、競合以外の理由によるエラー（接続断など）の 500
- グループ削除（`group_pg.go` の `DELETE FROM stock_items WHERE group_id = $1`）

## Postgres の意味論の前提（design.md D3）

- **1 つの文は原子的**: 今のコードの文はどれも `pgxpool` の上でトランザクションを張らずに実行される（autocommit）。autocommit の文はそれ自体が 1 つのトランザクションなので、他のトランザクションからは、文の前か後の状態しか見えない。そこで 1 つの SQL 文を 1 つの action にした
- **READ COMMITTED の「待って評価し直す」は 1 つの action にまとめる**: 1 文の `UPDATE` や `DELETE` が、別のトランザクションが更新中の行に当たると、Postgres は相手の終了を待ち、コミット後の最新の行で `WHERE` を評価し直す。相手が行を消していれば 0 行になる。PATCH の `UPDATE` と、current・conditional の `DELETE` はどれも 1 文なので、この動きを「最新のコミット済みの行で `WHERE` を評価する」1 つの action とした
- **行ロックを明示するのは forUpdate だけ**: forUpdate では DELETE が複数の文にまたがるトランザクションになるので、`lockedBy` で行ロックを表す。ロックを持つあいだは、PATCH の `UPDATE` も別の DELETE の `SELECT ... FOR UPDATE` も実行できない。ロックの持ち主がコミットするまでの削除は、他のトランザクションには見えないはずだが、モデルでは `LockedDelete` の時点で `exists` を偽にしている。その行に触れる他の action はロックで止まっているので、見え方の違いは結果に影響しない
- ロックを取るのは 1 行だけなので、デッドロックは起きない。`EventuallyResponds` がそれを確かめる

## 反例の読み方

`check.sh` は TLC のログを一時ディレクトリに残し、最後の行に場所を出す。`<設定>.log` の `State N: <action 名 ...>` が反例の各手順で、その下に変数の値が並ぶ。見る変数は `exists`、`wtb`、`pc`、`resp`、`patchResp`、`deletedWanted`。TLC は複数のワーカーで動くので、下の要約の d1 と d2 は、実行によって入れ替わることがある。

### Current

```
exists=TRUE, wtb=FALSE, p1 は wantToBuy=true を送る
  Get(d1)      want_to_buy = false を読む                 pc[d1]=got
  Patch(p1)    want_to_buy = true をコミット              wtb=TRUE, patchResp[p1]=200
  Delete(d1)   WHERE id だけの DELETE が行を消す           resp[d1]=204, deletedWanted=TRUE
```

確認（`Get`）と削除（`Delete`）のあいだに、別の端末の PATCH が `want_to_buy = true` をコミットすると、want to buy の商品が消える。

### CurrentDoubleDelete

```
exists=TRUE, wtb=FALSE
  Get(d2)      want_to_buy = false を読む                 pc[d2]=got
  Get(d1)      want_to_buy = false を読む                 pc[d1]=got
  Delete(d1)   行を消す                                   resp[d1]=204
  Delete(d2)   0 行（pgx.ErrNoRows）                      resp[d2]=500
```

同じ商品を 2 つの端末で同時に削除すると、後の方が 500 を返す。データは壊れないが、利用者にはエラーに見える。

## 修正案の比較

どちらの修正案も、`NoWantedDeleted`、`NoRaceServerError`、`EventuallyResponds` を満たす（`FixConditionalDelete`、`FixSelectForUpdate` が pass）。

| | 条件つき DELETE（`FixConditionalDelete`） | 行ロック（`FixSelectForUpdate`） |
|---|---|---|
| 変更の大きさ | `repo.Delete` の SQL に `AND want_to_buy = false` を足し、0 行のときの応答を決める | `repo` にトランザクションの関数を足し、ハンドラの `Get` → 確認 → `Delete` をその中に移す |
| 守り方 | 削除の文が、その瞬間の行で `want_to_buy` を確かめる。`Get` の結果に頼らない | 確認から削除まで行ロックで PATCH を止める |
| 0 行のとき | 行が無ければ 404、`want_to_buy` なら 409 を返せる。ただし区別には、0 行のあとにもう一度 `SELECT` が要る。そのあいだに PATCH が `want_to_buy` を true から false に戻すと、「0 行しか消えなかったのに、行は `want_to_buy = false` で残っている」状態になる。修正（#405）は、そこで 500 を返してはならない（409 を返すか、やり直す）。モデルは DELETE と 0 行の判定を 1 つの action にまとめているので、この経路は検査していない。どの応答にするかは #405 で決める | ロックを待った後の `SELECT ... FOR UPDATE` が 0 行を返すので、自然に 404 になる |
| 並行性 | ロックを持たない。DELETE と PATCH は待たない | DELETE のトランザクションのあいだ、同じ商品への PATCH と DELETE が待つ（1 行だけなので短い） |
| 実装上の注意 | `Get` は残してよい（404 と 409 の早期判定）。最終的な判断は DELETE の文が行う | トランザクションの `ROLLBACK` を、すべてのエラー経路で確実に行う |

pass が自明でないこと（どちらの修正案でも DELETE が 204 まで到達すること）は、一時的に不変条件「DELETE が 204 を返さない」を足すと TLC が破れることで確かめた。`FixSelectForUpdate` で、ロックを待った `SELECT ... FOR UPDATE` が、相手の削除とコミットの後に 404 で終わる手順があることも確かめた。

修正が入ったら、`expect.tsv` の `Current` と `CurrentDoubleDelete` の期待を pass に変え、`Mode` の値と対応表を実装に合わせて直す。
