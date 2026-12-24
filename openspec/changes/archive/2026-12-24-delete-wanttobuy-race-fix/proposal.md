## Why

#339 の TLA+ モデルで、`DELETE /api/stock-items/:id` に 2 つの穴が見つかった（#405）。確認（`repo.Get`）と削除（`repo.Delete`）が別の文で、削除の SQL に `want_to_buy` の条件が無いため、確認のあとに別の端末が want to buy にすると商品が消える（データの消失）。また、同じ商品への DELETE が並行すると、後の方が 0 行の削除で 500 を返す。

## What Changes

- repository に「want to buy でなければ削除する」メソッドを足す。SQL は `DELETE ... WHERE id = $1 AND group_id = $2 AND want_to_buy = false`。0 行なら行を読み直し、行が無ければ「見つからない」、あれば「want to buy なので消せない」を返す
- `Delete` ハンドラは、`Get` → 確認 → `Delete` をやめ、このメソッドの結果を 204 / 404 / 409 に対応づける。競合だけを理由に 500 を返さない
- 使われなくなる `repo.Delete`（無条件の削除）を repository のインターフェースから外す
- `tools/wanttobuy-delete/` のモデルを修正後のコードに合わせる。`Current` を条件つき削除にし、読み直しを別のステップにする。修正前の挙動は `Incident339`、`Incident339DoubleDelete` として fail を期待する設定で残す
- frontend は変えない（削除の失敗はステータスに関係なく同じ表示）

## Capabilities

### New Capabilities
（なし）

### Modified Capabilities
- `stock-items-api`：Delete stock item の要件に、並行する PATCH・DELETE があっても want to buy の商品を消さないこと、500 を返さないことを足す
- `wanttobuy-delete-model`：今のコードを表す設定が pass になり、修正前の挙動は過去の事故として fail を期待する

## Impact

- `backend/repository/stock_item.go`、`stock_item_pg.go`、`stock_item_test.go`（testcontainers）
- `backend/handler/stock_item.go`、`stock_item_test.go`（モック）。モックの repository を使う他のテストも、インターフェースの変更に合わせる
- `tools/wanttobuy-delete/`（モデル、cfg、`expect.tsv`、`covered.tsv`、README）
- API の応答の種類（204 / 404 / 409）は変わらない。0 行の削除が 500 から 404 または 409 になる

## ユーザーシナリオとテスト設計

シナリオが 6 件以上（9 件）のため、[`e2e-design.md`](./e2e-design.md) に切り出している（`specs/testing-strategy.md` の「記載上の注意」）。

内訳は、フロントエンドが 1 件（S-1：既存の削除の E2E がそのまま通る。新しい E2E は足さない）、バックエンドが 8 件（B-1〜B-8）。B-1〜B-4 は通常の 204・409・404・他のグループを、Backend Integration（testcontainers）と Backend Unit（モックのハンドラ）で見る。B-5〜B-7 は並行の順序で、行ロックを持たせた別のトランザクションと goroutine の削除を使い、削除がロック待ちに入ったことを `pg_blocking_pids` で確かめてから相手をコミットする（`time.Sleep` に頼らない）。0 行の削除と読み直しのあいだに割り込む順序（B-7）はテストでは作れないので、TLA+ の `Current`（2 ステップにした conditional）で網羅する。B-8 はハンドラが `Get` を呼ばないこと。E2E Preview は使わない。
