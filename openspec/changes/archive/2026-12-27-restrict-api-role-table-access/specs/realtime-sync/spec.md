## REMOVED Requirements

### Requirement: stock_items は RLS が有効で anon は SELECT のみ許可される
**Reason**: マイグレーション 007 で `anon` の SELECT ポリシーを削除し、ログインユーザーが自分のグループの行だけ SELECT できる形に変わっていた。要件が実態と合っていない。
**Migration**: 「stock_items はログインユーザーが自分のグループの行だけ SELECT できる」と、`database-api-access` の書き込み禁止の要件に置き換える。

## ADDED Requirements

### Requirement: stock_items はログインユーザーが自分のグループの行だけ SELECT できる
`stock_items` テーブルは Row-Level Security が有効である MUST。`authenticated` ロールは、`group_members` で自分（`auth.uid()`）が所属するグループの行だけ SELECT できる SHALL。`anon` ロールは行を読めない SHALL。書き込みの禁止は `database-api-access` に従う。バックエンドの接続ロールは RLS を通らない SHALL。

#### Scenario: 所属するグループの行だけ届く
- **WHEN** ログインユーザーが Realtime で `stock_items` を購読し、所属するグループと所属しないグループの行が変わる
- **THEN** 所属するグループの行の変更だけが届く

#### Scenario: anon は行を読めない
- **WHEN** `anon` ロールで `stock_items` を SELECT する
- **THEN** 0 行が返る

#### Scenario: バックエンドの書き込みは Realtime に届く
- **WHEN** バックエンドが接続ロールで `stock_items` に INSERT・UPDATE・DELETE する
- **THEN** RLS を通らずに書き込まれ、所属するユーザーに Realtime で届く
