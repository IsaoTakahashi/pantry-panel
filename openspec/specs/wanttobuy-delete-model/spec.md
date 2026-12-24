# wanttobuy-delete-model Specification

## Purpose
stock item の DELETE と PATCH の競合を TLA+ でモデル化し、どの順序で交互に実行されても今のコード（#405 の条件つき削除）が want to buy の商品を消さず、500 も返さないことを確かめる。修正前のコード（#339 で見つけた穴）と、採らなかった修正案（行ロック）も設定として残し、比べられるようにする。

## Requirements

### Requirement: want to buy の商品は削除されない
DELETE と PATCH がどの順序で実行されても、`want_to_buy = true` がコミットされている行を DELETE が削除してはならない MUST NOT。

#### Scenario: 今のコード
- **WHEN** 今のハンドラと SQL（条件つきの削除と、0 行のときの読み直し）を表す設定（`Current`）を検査する
- **THEN** 性質が成り立つ（pass）

#### Scenario: #405 の修正前のコード
- **WHEN** `Get` で確認してから無条件に削除する設定（`Incident339`）を検査する
- **THEN** 反例が出る（fail）。手順は、DELETE の `Get` が `want_to_buy = false` を読む → PATCH `wantToBuy = true` がコミットされる → DELETE の `Delete` が行を消す

#### Scenario: 削除の SQL に条件を足す修正案
- **WHEN** 削除の SQL に `AND want_to_buy = false` を足す修正案を検査する
- **THEN** #405 でこの案を採り、今のコードになったので `Current` で検査する（専用の設定 `FixConditionalDelete` は無くす）

#### Scenario: 行ロックを取る修正案
- **WHEN** DELETE をトランザクションにし、`SELECT ... FOR UPDATE` で行ロックを取ってから確認と削除をする設定（`FixSelectForUpdate`）を検査する
- **THEN** 性質が成り立つ（pass）。#405 では採らなかった案として残す

### Requirement: 並行する削除で 500 を返さない
同じ商品への DELETE が並行しても、DELETE は 204、404、409 のいずれかを返し、競合だけを理由に 500 を返してはならない MUST NOT。

#### Scenario: 今のコード
- **WHEN** `Current` を検査する（0 行の削除のあとの読み直しのあいだに、PATCH や別の DELETE が入る手順も含む）
- **THEN** 性質が成り立つ（pass）

#### Scenario: #405 の修正前のコード
- **WHEN** 2 つの DELETE だけを並行させる設定（`Incident339DoubleDelete`）を検査する
- **THEN** 反例が出る（fail）。後から `Delete` を実行した方が、0 行の削除（`pgx.ErrNoRows`）で 500 を返す

#### Scenario: 修正案
- **WHEN** 採らなかった修正案の設定（`FixSelectForUpdate`）を検査する
- **THEN** 性質が成り立つ（pass）

### Requirement: リクエストはいずれ応答する
公平性の仮定（処理中のリクエストはいずれ次の文を実行できる）のもとで、すべての DELETE と PATCH はいずれ応答する SHALL。

#### Scenario: 修正案
- **WHEN** `Current` と `FixSelectForUpdate` を検査する
- **THEN** この性質は成り立つ（TLC は不変条件の反例で止まるので、fail を期待する設定ではこの性質を検査しない）
