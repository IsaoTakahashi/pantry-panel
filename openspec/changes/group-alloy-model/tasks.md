## 1. 検査の基盤

- [x] 1.1 `tools/tla/check.sh` の `covered.tsv` のずれの検出を共通のスクリプトに切り出し、`tools/tla/test.sh` が通ることを確かめる
- [x] 1.2 `tools/alloy/check.sh`（jar の取得とハッシュ、`exec` の出力の読み取り、期待との比較、終了コード 0〜3）を書く
- [x] 1.3 `tools/alloy/test.sh` と testdata（期待どおり、食い違い、ずれ、壊れたモデル、ハッシュの不一致）を書く

## 2. モデル

- [ ] 2.1 共通のモジュール（テーブル、外部キー、cascade、一意性、権限、RLS、`RequireGroup`、操作の部品）を書く
- [ ] 2.2 `Target.als`（#320 の仕様）を書き、性質がすべて成り立つことを確かめる
- [ ] 2.3 `Current.als`（今のコード）を書き、反例が出た性質をコードと照らして確かめ、期待を決める。コードの不具合なら Issue にする
- [ ] 2.4 pass が自明でないことを確かめる（性質ごとの変異、反例に必要な歩数）
- [ ] 2.5 `covered.tsv` と README（実装との対応表、抽象化の前提、反例の要約、決めた仕様）を書く

## 3. CI と仕上げ

- [ ] 3.1 `formal.yml` に Alloy の検査を足し、`actionlint` と自己テストを通す
- [ ] 3.2 コードレビューのサブエージェントで差分を見る
- [ ] 3.3 `openspec validate` を通し、ブランチ上で archive する
- [ ] 3.4 PR を作り、CI を確かめる
