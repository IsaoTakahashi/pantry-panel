## Why

`DELETE /api/stock-items/:id` は「want to buy なら 409、そうでなければ削除」を、確認（`repo.Get`）と削除（`repo.Delete`）の 2 つの文で行う。あいだにトランザクションもロックも無く、削除の SQL にも `want_to_buy` の条件が無い。そのため、確認のあとで別の端末の PATCH `wantToBuy = true` がコミットされると、want to buy の商品が消える（#339）。データの消失なので、どの順序でも約束が守られるかをモデル検査で確かめ、修正案のうちどれが約束を守るかも示す。

## What Changes

- TLA+ モデル `tools/wanttobuy-delete/model/WantToBuyDelete.tla` を追加する。DELETE と PATCH のリクエストを、Postgres（READ COMMITTED、各文は autocommit）の文の単位で交互に実行する
- 設定 3 つと期待する判定を `expect.tsv` に置く
  - `Current`：今のコード。「want to buy の商品は削除されない」の反例が出ることを期待する（fail）
  - `FixConditionalDelete`：削除の SQL に `AND want_to_buy = false` を足す修正案。pass を期待する
  - `FixSelectForUpdate`：トランザクションの中で `SELECT ... FOR UPDATE` してから確認・削除する修正案。pass を期待する
- 並行する 2 つの DELETE の後の方が 500 を返すことも、別の性質と設定（`CurrentDoubleDelete`、fail を期待）で記録する
- `covered.tsv` に `backend/handler/stock_item.go` と `backend/repository/stock_item_pg.go` を載せ、実装とのずれを検出する
- `.github/workflows/formal.yml` に、このモデルの paths と検査の step を足す
- 反例が出たら、プロダクトコードの修正用の Issue を作る（修正はこの change では行わない）

## Capabilities

### New Capabilities
- `wanttobuy-delete-model`：want to buy の確認と DELETE の競合を TLA+ でモデル化し、どの順序でも want to buy の商品が消えないか、修正案がそれを守るかを確かめる

### Modified Capabilities
（なし。`formal-verification` の要件は、モデルを 1 つ足しても変わらない）

## Impact

- 追加：`tools/wanttobuy-delete/`（モデル、cfg、`expect.tsv`、`covered.tsv`、`README.md`）
- 変更：`.github/workflows/formal.yml`（paths と step）
- プロダクトコード（`backend/`）は変えない
- `backend/handler/stock_item.go` は他のハンドラも含むので、関係のない変更でも formal の CI が乖離の warning を出す（失敗はしない）
