## 1. 生成器と spy

- [ ] 1.1 `backend/handler/stock_item_property_test.go` を作り、PATCH ボディのモデル（`name` / `category` / `wantToBuy` / `imageUrl` の状態）と、そこから JSON を組み立てる生成器（キーの順序・空白・キー名の大文字小文字・未知のキー・重複キー）を定義する。`UpdateParams` を記録する spy の repository を用意する（既存の `mockStockItemRepo` で足りればそれを使う）。`go test -run Property ./handler/` がコンパイルされ通ることで確認する

## 2. プロパティ

- [ ] 2.1 `parseImageURLPatch` 単体: 空 → nil、`null` → Value nil、JSON 文字列 → エスケープを解いた値、不正な型 → エラー（panic しない）を検証する。テストが通ることで確認する
- [ ] 2.2 handler を通した変換: 任意のボディについて、repository に渡る `UpdateParams` がモデルから求めた期待値と一致すること（`imageUrl` の 3 状態、`name` / `category` / `wantToBuy`、`SourceURL` は nil）を検証する。テストが通ることで確認する
- [ ] 2.3 不正な `imageUrl` のボディは 400 になり、repository が呼ばれないことを検証する。テストが通ることで確認する
- [ ] 2.4 proposal.md の分布確認表の分類が、それぞれ 1 件以上生成されていることを `rapid.Check` のあとで判定する。判定条件を一時的に満たせなくすると落ちることを確認する

## 3. 検証

- [ ] 3.1 `stock_item.go` を一時的に壊して（proposal.md のミューテーション表の全種類を 1 つずつ）、表どおりにプロパティが落ちる／通ることを確認し、元に戻す（変更はコミットしない）。PR に結果を記載する
- [ ] 3.2 `go test -run Property -v ./handler/` の実行時間が数秒以内であることを確認する
- [ ] 3.3 `golangci-lint run`・`go test ./...` がローカルで通り、push 後に `gh pr checks --watch` で CI が通ることを確認する
