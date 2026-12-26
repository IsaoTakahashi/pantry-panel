## 1. 変更

- [x] 1.1 `stock_item_property_test.go` の `nearKeys` に `sourceUrl` の各綴りを加え、`fieldNames` から `sourceurl` を外し、`SourceURL == nil` の確認を消す。`backend/repository/stock_item.go` の `UpdateParams.SourceURL` と `SourceURLUpdate` を消す
- [x] 1.2 `frontend/src/types/stockItem.ts` の `UpdateStockItemRequest` から `sourceUrl` を消す

## 2. 検証

- [x] 2.1 `sourceUrl` を handler が誤って扱うよう一時的に壊すと（例: `UpdateStockItemRequest` に `SourceURL` を足して `Name` に入れる）、プロパティテストが落ちることを確かめる。壊した変更は戻す
- [x] 2.2 `go build ./...`・`go vet ./...`・`go test ./...`（backend）、`npx biome check`・`npx tsc --noEmit`・`npm test`（frontend）がローカルで通り、push 後に `gh pr checks --watch` で CI が通ることを確認する

### 2.1 の結果

handler の `UpdateStockItemRequest` に `SourceURL` を足し、値があれば `Name` に入れるよう一時的に壊したところ、`TestPropertyPatchImageURLAbsent` / `Null` / `String` / `Invalid` の 4 つが落ちた。変更前のテストは `sourceUrl` をボディに入れなかったので、同じ壊し方を検出できなかった。壊した変更は戻した。
