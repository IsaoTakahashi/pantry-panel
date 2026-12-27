## Why

Supabase では `public` スキーマのテーブルに `anon` と `authenticated` の全権限が自動で付く。アプリが守りを RLS だけに頼っているため、RLS を有効にし忘れたテーブルは、公開されている anon key で誰でも読み書きできてしまう。本番では `groups` の RLS が無効のままで（マイグレーション 005 で作成し、007 の対象から漏れた）、グループの一覧の取得・名前の変更・削除が REST API から可能だった。#320 の下調べで見つけた（#429）。

## What Changes

- マイグレーション 013 を追加する
  - `groups` の RLS を有効にする（ポリシーは作らない。`anon` と `authenticated` からは読み書きできなくなる）
  - `groups`、`group_members`、`invitations`、`stock_items`、`render_timings` から、`anon` と `authenticated` の INSERT・UPDATE・DELETE・TRUNCATE を取り消す（RLS が漏れても書き込めないよう、権限でも塞ぐ。TRUNCATE は RLS の対象外なので、権限でしか止められない）
  - SELECT は残す（`stock_items` の Realtime と、RLS のポリシーが参照する `group_members` に必要）
- テストで Supabase のロールと既定の権限を再現し、各テーブルへの書き込みが拒否され、`groups` の SELECT が 0 行になることを確かめる
- `realtime-sync` の古い要件（`anon` に SELECT のポリシーがある）を、007 以降の実態（ログインユーザーが自分のグループの行だけ SELECT できる）に合わせる
- 本番には、ほかのマイグレーションと同じく Supabase の SQL エディタで適用する

## Capabilities

### New Capabilities
- `database-api-access`: Supabase の公開 API ロール（`anon`、`authenticated`）がアプリのテーブルに対してできることの上限

### Modified Capabilities
- `realtime-sync`: `stock_items` の RLS の要件を、`anon` の SELECT ポリシーから、ログインユーザーが自分のグループの行だけ SELECT できる形に改める

## Impact

- `backend/db/migrations/013_restrict_api_role_table_access.sql`（新規）
- `backend/repository/` のテスト（testcontainers）
- フロントエンドは REST API（PostgREST）でテーブルを読み書きしておらず、Realtime で `stock_items` を受けるだけなので影響しない。バックエンドは RLS を通らない接続ロールで読み書きするので影響しない
- 本番の DB への適用（SQL エディタ）が必要
