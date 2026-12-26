## 1. モデル

- [x] 1.1 `tools/active-group/model/ActiveGroup.tla` を D2〜D4 で書く
- [x] 1.2 設定（D5）と `expect.tsv`、`covered.tsv`（`--rehash`）を書く
- [x] 1.3 `tools/tla/check.sh tools/active-group` を終了コード 0 にし、他のモデルも 0 のままにする
- [x] 1.4 fail の設定が狙った理由で破れることを反例で確かめる。`Current` で反例が出たら、コードと照らして実際の不具合か確かめる
- [x] 1.5 pass が自明でないことを確かめる：到達性（別アカウントでの再ログイン、脱退後の推測、先行取得の失敗と確定後の取り直し、所属未確定）と、性質ごとの変異

## 2. CI と文書

- [x] 2.1 `formal.yml` に paths と step を足し、`tools/tla/test.sh` と `actionlint` を通す
- [x] 2.2 README を書く（実装との対応表、抽象化の前提、反例の要約）

## 3. 仕上げ

- [ ] 3.1 コードレビューのサブエージェントで差分を見る
- [ ] 3.2 `Current` で反例が出たら修正用の Issue を作る
- [ ] 3.3 PR を作り、formal の CI が通ることを確かめる
- [ ] 3.4 `openspec validate` を通し、ブランチ上で archive する
