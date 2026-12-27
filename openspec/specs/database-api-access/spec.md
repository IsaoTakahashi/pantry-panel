# database-api-access Specification

## Purpose
Supabase の公開 API ロール（`anon`、`authenticated`）がアプリのテーブルに対してできることの上限を定める。書き込みはバックエンドの接続ロールだけが行い、公開 API ロールからは RLS と権限の 2 段で書き込みを止める。

## Requirements

### Requirement: 公開 API ロールはアプリのテーブルに書き込めない
`anon` と `authenticated` のロールは、`groups`、`group_members`、`invitations`、`stock_items`、`render_timings` に対して INSERT・UPDATE・DELETE・TRUNCATE の権限を持ってはならない（MUST NOT）。書き込みはバックエンドの接続ロールだけが行う SHALL。

#### Scenario: anon は書き込めない
- **WHEN** `anon` ロールで 5 つのテーブルのいずれかに INSERT・UPDATE・DELETE・TRUNCATE を試みる
- **THEN** PostgreSQL が権限エラーを返し、行は変わらない

#### Scenario: authenticated は書き込めない
- **WHEN** `authenticated` ロールで 5 つのテーブルのいずれかに INSERT・UPDATE・DELETE・TRUNCATE を試みる
- **THEN** PostgreSQL が権限エラーを返し、行は変わらない

#### Scenario: バックエンドは書き込める
- **WHEN** バックエンドの接続ロールで 5 つのテーブルに書き込む
- **THEN** 書き込みが成功する

### Requirement: groups は公開 API ロールから読めない
`groups` テーブルは Row-Level Security が有効である MUST。`anon` と `authenticated` に SELECT を許すポリシーを持たない SHALL。

#### Scenario: anon と authenticated は groups を読めない
- **WHEN** `groups` に行がある状態で、`anon` または `authenticated` ロールで `groups` を SELECT する
- **THEN** 0 行が返る

### Requirement: アプリのテーブルはすべて RLS が有効である
`public` スキーマのアプリのテーブル（`groups`、`group_members`、`invitations`、`stock_items`、`render_timings`）は Row-Level Security が有効である MUST。新しいテーブルを足すマイグレーションは、同じマイグレーションで RLS を有効にする SHALL。

#### Scenario: RLS が無効のテーブルが無い
- **WHEN** すべてのマイグレーションを流したあとで、`public` スキーマのテーブルの `relrowsecurity` を調べる
- **THEN** すべてのテーブルで有効になっている
