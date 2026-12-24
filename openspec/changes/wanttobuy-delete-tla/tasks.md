## 1. モデル

- [x] 1.1 `tools/wanttobuy-delete/model/WantToBuyDelete.tla` を書く（D2〜D5）
- [x] 1.2 設定 4 つ（D6）と `expect.tsv` を書く
- [x] 1.3 `covered.tsv` を書き、`tools/tla/check.sh --rehash tools/wanttobuy-delete` でハッシュを記録する
- [x] 1.4 `tools/tla/check.sh tools/wanttobuy-delete` が終了コード 0 になることを確かめる
- [x] 1.5 ミューテーションで確かめる：`FixConditionalDelete` から条件を外す、`FixSelectForUpdate` でロックを取らない、のそれぞれで `check.sh` が終了コード 1 になる
- [x] 1.6 pass が自明でないことを確かめる：修正案の 2 設定に一時的に不変条件「DELETE が 204 を返さない」を足すと TLC が破れる（削除まで到達している）ことを確かめ、外す

## 2. CI と文書

- [x] 2.1 `formal.yml` に paths と検査の step を足し、`tools/tla/test.sh` と `actionlint` を通す
- [x] 2.2 `README.md` を書く（実装との対応表、D3 の意味論の前提、反例の要約、修正案の比較）

## 3. 仕上げ

- [ ] 3.1 反例が出たら修正用の Issue を作り、README と `expect.tsv` からリンクする
- [ ] 3.2 PR を作り、formal の CI が成功することを確かめる
- [ ] 3.3 `openspec validate` を通し、ブランチ上で archive する
