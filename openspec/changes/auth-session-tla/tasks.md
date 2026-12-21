## 1. 共通の実行基盤（tools/tla）

- [ ] 1.1 `tools/tla/testdata/` に自己テスト用のモデルを置く（性質が成り立つもの、反例が出るもの、構文エラー）。各ディレクトリに `expect.tsv` と `covered.tsv` を置く
- [ ] 1.2 `tools/tla/test.sh` を書く。判定（pass / fail / error）、終了コード（0 / 1 / 2 / 3）、ハッシュのずれ、ファイルの欠落、`formal.yml` の paths が各モデルの `covered.tsv` を含むことを確かめる。この時点では失敗することを確認する
- [ ] 1.3 `tools/tla/check.sh` を書く。jar の取得とハッシュ確認（tla2tools 1.7.4）、`mise exec` の java で設定ごとに TLC を実行、判定と期待の照合、`covered.tsv` のハッシュ照合、`--rehash`
- [ ] 1.4 `tools/tla/test.sh` が通ることを確認する

## 2. 認証・ログアウトのモデル（tools/auth-session）

- [ ] 2.1 `AuthSession.tla` を書く（design.md D5 の状態・action・性質）
- [ ] 2.2 `Current.cfg` を書き、pass になることを確認する
- [ ] 2.3 `Incident260.cfg` を書き、`EventuallySettles` の反例が #260 の手順になることを確認する
- [ ] 2.4 `Incident309.cfg` を書き、`NoWrongLogout` の反例が #309 の手順になることを確認する
- [ ] 2.5 `CurrentRateLimit.cfg` と `CurrentKeyRevoked.cfg` を書き、`NoWrongLogout` の反例がそれぞれ既知の穴 A・B の手順になることを確認する。A・B の Issue を作る
- [ ] 2.6 `NoClearCurrentRoute.cfg` を検査し、結果を README に記録して `expect.tsv` に反映する
- [ ] 2.7 わざと壊した変更（例: SSR が exp を見ずに 401 で cookie を消す）で反例が出ることを確かめ、元に戻す（モデルが性質を本当に検査していることの確認）
- [ ] 2.8 `expect.tsv`、`covered.tsv`（design.md の表の実装ファイル）、README.md（action と実装の対応表、auth-js の版と挙動の表、反例の読み方、既知の穴の Issue、`NoClearCurrentRoute` の結果）を書く
- [ ] 2.9 `tools/tla/check.sh tools/auth-session` が終了コード 0 で終わることを確認する

## 3. CI

- [ ] 3.1 `.github/workflows/formal.yml` を書く（paths、permissions、concurrency、mise、jar のキャッシュ、終了コード 2 は警告）
- [ ] 3.2 `actionlint` があれば通す。PR で `formal.yml` が走って成功することを確認する
- [ ] 3.3 判定が期待と違うと CI が失敗することを、一時的なコミットで確認して戻す

## 4. 仕上げ

- [ ] 4.1 反例（#260、#309、既知の穴 A・B）の要約を PR 本文に貼る
- [ ] 4.2 現行の設定で反例が出た場合は Issue を作り、ここにリンクする
- [ ] 4.3 `openspec validate auth-session-tla` を通し、ブランチ上で archive する
