## Why

`stock-items-api` の Requirement「Update stock item」は、`PATCH /api/stock-items/:id` で `sourceUrl` を更新・null で消去できるとしている（Scenario「Update sourceUrl」）。しかし実装はこれを扱っていない（#401）。

- handler の `UpdateStockItemRequest` に `sourceUrl` がなく、送っても無視される
- SQL（`stock_item_pg.go` の `Update`）は `source_url` を更新しない
- `repository.UpdateParams.SourceURL`（`*SourceURLUpdate`）は定義だけあって、どこからも設定されない
- frontend の `UpdateStockItemRequest` 型に `sourceUrl?: string | null` があるが、PATCH で送っている呼び出し元はない

`sourceUrl` は URL から登録したときに作成時（POST）にだけ設定し、カードにリンクとして表示する。あとから編集する画面はなく、必要とされていない。#324（PATCH の imageUrl のプロパティテスト）で食い違いが見つかり、Issue #401 で spec を実装に合わせると決めた。

## What Changes

- spec: Requirement「Update stock item」から `sourceUrl` の更新を外す。Scenario「Update sourceUrl」を、「PATCH のボディの `sourceUrl` は無視され、値は変わらない」に置き換える
- backend: 使われていない `UpdateParams.SourceURL` と `SourceURLUpdate` を消す
- backend テスト: #324 のプロパティテスト（`stock_item_property_test.go`）は、`sourceUrl` を「扱いが決まっていないのでボディに入れない」としていた。spec で「無視する」と決まるので、`sourceUrl` の各綴りを無視されるべきキー（`nearKeys`）に加え、ランダムなキーからの除外（`fieldNames`）を外す。消えたフィールドを見る `SourceURL == nil` の確認は消す
- frontend: `UpdateStockItemRequest` 型から `sourceUrl` を消す

振る舞いは変わらない。

## Capabilities

### New Capabilities

（なし）

### Modified Capabilities

- `stock-items-api`: Requirement「Update stock item」から `sourceUrl` の更新を外し、PATCH の `sourceUrl` は無視されることを書く

## Impact

- `openspec/specs/stock-items-api/spec.md`
- `backend/repository/stock_item.go`、`backend/handler/stock_item_property_test.go`
- `frontend/src/types/stockItem.ts`
- API の振る舞い・DB への影響なし

## ユーザーシナリオとテスト設計

振る舞いを変えない変更なので、新しいユーザーシナリオはない。spec で決まった「PATCH の `sourceUrl` は無視される」を、既存のプロパティテスト B-2 / B-3（`TestPatchBodyReachesRepository` 系。ボディの未知のキーは無視されて repository に渡らない）の入力に `sourceUrl` を加えて確かめる。

| 観点 | 確かめ方 |
|---|---|
| ボディの `sourceUrl`（大文字小文字の違いを含む）は無視され、他のフィールドの変換に影響しない | `nearKeys` に `sourceUrl` / `SourceUrl` / `SOURCEURL` / `sourceurl` を加え、既存のプロパティで `UpdateParams` がモデルどおりであることを確かめる |
| フィールドを消してもビルド・既存テストが通る | `go build ./...`、`go test ./...`、`npx tsc --noEmit`、`npm test` |

E2E: 追加しない。UI から PATCH で `sourceUrl` を送る経路がないため。
