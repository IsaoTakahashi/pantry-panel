## Context

- `Delete` ハンドラ（`backend/handler/stock_item.go`）：`repo.Get` → `WantToBuy` なら 409 → `repo.Delete`。`repo.Delete` のエラーはすべて 500（`pgx.ErrNoRows` も含む）
- `repo.Delete`（`backend/repository/stock_item_pg.go`）：`DELETE FROM stock_items WHERE id = $1 AND group_id = $2`。0 行なら `pgx.ErrNoRows`
- `Update`（PATCH）：1 文の `UPDATE ... SET want_to_buy = COALESCE($5, want_to_buy) ... RETURNING`。0 行なら 404
- どの文も `pgxpool` の上で、トランザクションを張らずに実行される（autocommit）。分離レベルは Postgres の既定の READ COMMITTED
- 共通の検査基盤 `tools/tla/check.sh` と `formal.yml` は #317 で作った。モデルは `tools/<対象>/` に置き、skill 文書は作らない

## Goals / Non-Goals

**Goals:**
- 今のコードで「want to buy の商品は削除されない」が破れる手順を、反例として記録する
- 修正案 2 つ（条件つき DELETE、`SELECT ... FOR UPDATE`）がその約束を守ることを示し、修正 Issue の判断材料にする
- CI でモデルを検査し、実装が変わったら乖離の warning で気づけるようにする

**Non-Goals:**
- プロダクトコードの修正（別の Issue）
- グループ削除（`group_pg.go` の `DELETE FROM stock_items WHERE group_id = $1`）。グループごと消す意図的な処理なので対象外
- 実 Postgres での再現テスト（修正 Issue の回帰テストとして書く）
- 名前・カテゴリ・画像の更新。`want_to_buy` 以外の列は性質に関係しない

## Decisions

### D1. 置き場所とファイル
`tools/auth-session/` と同じ形にする。

```
tools/wanttobuy-delete/
  model/WantToBuyDelete.tla
  model/{Current,CurrentDoubleDelete,FixConditionalDelete,FixSelectForUpdate}.cfg
  expect.tsv
  covered.tsv   # backend/handler/stock_item.go, backend/repository/stock_item_pg.go
  README.md     # 実装との対応表、Postgres の意味論の前提、反例の要約
```

`formal.yml` に、このモデルの paths（`tools/wanttobuy-delete/**` と covered の 2 ファイル）と検査の step を足す。step は `if: ${{ !cancelled() }}` で、auth-session の step が失敗しても実行する。乖離の warning の文面は、このモデルのパスを指すようにする（auth-session の step の文面はパスを直書きしている）。`tools/tla/test.sh` が、covered のファイルが paths に無いと失敗するので、足し忘れは自己テストで捕まる。

### D2. 状態
- 行：`exists`（BOOLEAN）、`wtb`（BOOLEAN、初期値は非決定的）、`lockedBy`（行ロックを持つトランザクション、または none）
- DELETE リクエスト（定数 `Deletes`）ごとに、プログラムカウンタ、`Get` で読んだ値、応答
- PATCH リクエスト（定数 `Patches`）ごとに、書き込む値（開始時に非決定的に TRUE / FALSE）と応答
- ゴースト変数 `deletedWanted`：`wtb = TRUE` の行を削除したら TRUE

### D3. 文の粒度と Postgres の意味論
1 つの SQL 文を 1 つの action にする。autocommit の文はそれ自体がトランザクションなので、他の文から見ると原子的に見える。

- 1 文の `UPDATE` や条件つきの `DELETE` が、別のトランザクションが更新中の行に当たると、Postgres は相手のコミットを待ち、更新後の行で WHERE を評価し直す（READ COMMITTED の再評価）。PATCH も 1 文なので、この「待って評価し直す」は「最新のコミット済みの行で WHERE を評価する」原子的な action にまとめてよい
- 例外は `FixSelectForUpdate` で、DELETE 側が複数の文にまたがるトランザクションになる。ここだけ行ロックを明示的に持つ。PATCH の `UPDATE` と別の DELETE の `SELECT ... FOR UPDATE` は、`lockedBy` が他人のあいだは実行できない（待つ）
- ロックを取るのは 1 行だけなので、デッドロックは起きない。「リクエストはいずれ応答する」で確かめる

### D4. モード（定数 `Mode`）
- `"current"`：`Get`（読むだけ）→ `wtb` なら 409 → 無条件の `DELETE`。0 行なら 500
- `"conditional"`：`Get` → `wtb` なら 409 → `DELETE ... AND want_to_buy = false`。0 行なら、行が無ければ 404、あれば 409。0 行のときの応答の決め方は修正 Issue で決める。モデルでは「500 にしない」ことだけを表す
- `"forUpdate"`：`BEGIN` → `SELECT ... FOR UPDATE`（行が無ければ 404 で終了）→ `wtb` なら 409 で終了 → `DELETE` → `COMMIT`（ロックを放す）

### D5. 性質
- `TypeOK`
- `NoWantedDeleted == ~deletedWanted`（不変条件）
- `NoRaceServerError`（不変条件）：DELETE の応答が 500 にならない
- `EventuallyResponds`：すべてのリクエストがいずれ応答する。各リクエストの action に弱公平性を置く

### D6. 設定と期待
| 設定 | Mode | Deletes / Patches | 期待 |
|---|---|---|---|
| Current | current | {d1} / {p1} | fail：NoWantedDeleted |
| CurrentDoubleDelete | current | {d1, d2} / {} | fail：NoRaceServerError |
| FixConditionalDelete | conditional | {d1, d2} / {p1, p2} | pass：TypeOK, NoWantedDeleted, NoRaceServerError, EventuallyResponds |
| FixSelectForUpdate | forUpdate | {d1, d2} / {p1, p2} | pass：同上 |

`Current` は反例を最短にするため 1 つずつにする。`expect.tsv` の fail は破れる性質を 1 つだけ書く規則なので、2 つの穴を別の設定に分ける。

### D7. 反例が出たら
`Current` と `CurrentDoubleDelete` の反例（手順）を README に要約し、修正用の Issue を 1 つ作る（2 つの穴は同じハンドラの修正で直るので、まとめる）。修正が入ったら、`Current` の期待を pass に変える。

## Risks / Trade-offs

- [文を原子的とみなす抽象] 1 文の中の「ロック待ち → 再評価」を 1 action にまとめている → D3 の根拠を README に書き、`FixSelectForUpdate` だけはロックを明示する。実 Postgres での確認は修正 Issue の回帰テストで行う
- [乖離の warning が多い] `backend/handler/stock_item.go` は他のハンドラも含む → 失敗にはしない仕組みなので受け入れる。warning を見て、Delete と Update に関係が無ければ `--rehash` する
- [状態空間] リクエストが 4 つでも小さい（数百状態の見込み）。CI の時間はほぼ増えない
