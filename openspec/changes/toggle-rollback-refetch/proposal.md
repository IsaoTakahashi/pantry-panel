## Why

買いたいの切り替え（`handleToggleWantToBuy`）が失敗すると、対象の商品の `wantToBuy` を押す前の値に書き戻す。この書き戻しは取得の通し番号に乗っていないため、押した後に届いたサーバーの値を上書きする。そのあと取り直しも起きないので、一覧はサーバーと違う値のまま落ち着く（Issue #338 の残り）。PATCH がサーバーでは成功したのに、クライアントではタイムアウトなどで失敗した場合も同じことが起きる。

Issue #338 の本体（3 経路の通し番号の共有、逆順に届くケースのテスト）は #367 と #378 で済んでいる。TLA+ モデルを今のコードに合わせる作業は #319 に回す。

## What Changes

- `handleToggleWantToBuy` が失敗したら、今までどおり対象の商品の `wantToBuy` だけを書き戻す。そのあと、取得と同じ通し番号に乗せて一覧を 1 回取り直し、サーバーの値で落ち着かせる
- 取り直しの失敗は表示しない（`error` にも `mutationError` にも入れない）。圏外などで取り直せなければ、書き戻した値のまま残る
- グループが切り替わっていたり、より新しい取得・書き換えが反映済みだったりすれば、取り直しの応答は捨てる

## Capabilities

### New Capabilities

なし

### Modified Capabilities

- `stock-items-list`: 「買いたいリストへのトグル」に、失敗したら書き戻したうえで一覧を取り直し、サーバーの値で落ち着くシナリオを足す

## Impact

- `frontend/src/app/stock-items/useStockItems.ts`（`handleToggleWantToBuy` の catch）
- `frontend/src/app/stock-items/useStockItems.mutation.test.ts`（失敗時の取り直しのテスト。既存の「失敗したら取得しない」前提のテストがあれば合わせる）
- API 契約・バックエンドは変えない。切り替えが失敗したときだけ GET `/api/stock-items` が 1 回増える
- 設計書: `docs/superpowers/specs/2026-12-22-toggle-rollback-refetch-design.md`
