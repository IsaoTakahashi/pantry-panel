## ADDED Requirements

### Requirement: Alloy のモデルも同じ規約で検査する
Alloy のモデルは、TLA+ のモデルと同じく、コマンドごとに期待する判定を持ち、判定が期待と違えば失敗、対応する実装が変われば警告とする SHALL。期待する判定はモデルの中の `expect` で書く。Alloy の `exec` の終了コード（食い違いがあれば 1）は、どのコマンドが食い違ったかを示さず、異常終了や途中で止まった実行とも区別できないため、検査のスクリプトは出力（`receipt.json`）から各コマンドの判定を読む MUST。

#### Scenario: Alloy のコマンドの判定が期待と違う
- **WHEN** `expect 0` の `check` で反例が見つかる
- **THEN** 検査は終了コード 1 で失敗し、食い違ったコマンドの名前を出す

#### Scenario: Alloy のモデルの対応する実装が変わった
- **WHEN** `covered.tsv` に載ったファイルの内容が記録と違う
- **THEN** 判定がすべて期待どおりなら、検査は終了コード 2 で警告を出す

#### Scenario: Alloy の出力が読めない
- **WHEN** モデルの構文の誤りなどで、`exec` の出力からコマンドの判定を読めない
- **THEN** 検査は失敗する（判定が期待どおりとは扱わない）

### Requirement: Alloy の版を固定する
検査に使う Alloy の jar は版と SHA-256 を固定する MUST。

#### Scenario: Alloy の jar のハッシュが合わない
- **WHEN** 取得した jar の SHA-256 が記録と違う
- **THEN** 検査は終了コード 3 で止まり、モデルを実行しない
