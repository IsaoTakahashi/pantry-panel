## 1. モデル

- [x] 1.1 `StockItemsSync.tla` を D1〜D4 で作り直す
- [x] 1.2 設定 5 つ（D5）と `expect.tsv` を書き、旧 cfg と `scripts/check.sh` を消す
- [x] 1.3 `covered.tsv` を書いて `--rehash` し、`tools/tla/check.sh tools/stock-items-sync` を終了コード 0 にする
- [x] 1.4 fail の設定（`Current` と、過去の挙動・採らなかった案の 3 設定）の反例が、期待どおりの理由で破れていることを確かめる
- [x] 1.5 pass が自明でないことを確かめる：一時的な不変条件で、`applyLocal` のあとの取り直し、切り替えの 3 通りの結果、連番による破棄にそれぞれ到達していることを示す

## 2. CI と文書

- [x] 2.1 `formal.yml` に paths と step を足し、`tools/tla/test.sh` と `actionlint` を通す
- [x] 2.2 README を書く（実装との対応表、抽象化の前提、反例の要約）

## 3. 仕上げ

- [ ] 3.1 コードレビューのサブエージェントで差分を見る
- [x] 3.2 反例が `Current` で出たら修正用の Issue を作る（#415）
- [ ] 3.3 PR を作り、formal の CI が通ることを確かめる
- [ ] 3.4 `openspec validate` を通し、ブランチ上で archive する
