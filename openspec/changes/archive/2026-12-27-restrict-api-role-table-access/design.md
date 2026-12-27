## Context

- バックエンド（Go、Lambda）は `DATABASE_URL` の接続ロールで読み書きし、RLS を通らない
- フロントエンドは Supabase JS を Realtime の購読（`stock_items`）にだけ使い、REST API でテーブルを読み書きしない
- Supabase は `public` のテーブルに `anon` と `authenticated` の全権限（SELECT・INSERT・UPDATE・DELETE・TRUNCATE・REFERENCES・TRIGGER）を自動で付ける。本番の 5 テーブルもそうなっている
- 本番の RLS の状態: `stock_items`・`group_members`・`invitations` は有効で SELECT のポリシーだけ、`groups` は無効、`render_timings` は有効でポリシーなし

## Goals / Non-Goals

**Goals:**
- `anon` と `authenticated` が REST API からアプリのテーブルに書き込めないことを、RLS と権限の 2 段で保証する
- `groups` を REST API から読めないようにする
- Realtime（`authenticated` が自分のグループの `stock_items` を受け取る）は今のまま動く

**Non-Goals:**
- SELECT の権限の取り消し（Realtime と RLS のサブクエリが使うため。`groups` は RLS で 0 行になる）
- 将来作るテーブルの既定の権限（`ALTER DEFAULT PRIVILEGES`）の変更。Supabase の管理するロールの既定に触れるため、この変更では行わず、#320 のモデルで「新しいテーブルに RLS があるか」を検査する方向で扱う

## Decisions

### D1. `groups` は RLS を有効にし、ポリシーは作らない
フロントエンドは `groups` を読まないので、許可するポリシーは要らない。必要になったら、そのときに `group_members` と同じ形（自分の所属だけ）で足す。

### D2. 書き込みの権限も取り消す
RLS を有効にし忘れたテーブルがあっても書き込めないよう、権限の段階でも塞ぐ。TRUNCATE は RLS の対象外なので、RLS が有効でポリシーの無い `render_timings` も対象にする。`REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON groups, group_members, invitations, stock_items, render_timings FROM anon, authenticated`。`REFERENCES` と `TRIGGER` は REST API から使えないので残す（取り消しても害は無いが、変更を最小にする）。
代替案: すべての権限を取り消し、`authenticated` の `stock_items` と `group_members` の SELECT だけ付け直す。より厳しいが、Realtime の動きを本番で確かめ直す範囲が広がるので採らない。

### D3. ロールが無い環境でも流せる形にする
testcontainers やローカルには `anon`・`authenticated` のロールが無い。既存のマイグレーションと同じく `DO $$ ... IF EXISTS (SELECT 1 FROM pg_roles ...)` で囲む。

### D4. テストは Supabase の既定を再現する
`render_timing_test.go` と同じく、テスト内でロールを作り、`GRANT ALL` で Supabase の既定を再現してから 013 を流し、`SET LOCAL ROLE` で各操作が拒否されることを確かめる。013 を流したあとに `GRANT ALL` すると取り消しが打ち消されるので、順序に注意する（ロールと権限の再現 → 005〜011 → 013）。

## Risks / Trade-offs

- [Realtime が止まる] → SELECT は取り消さない。本番に適用したあと、2 端末で在庫の変更が届くことを確かめる
- [適用前に公開リポジトリで内容が知られる] → 本番に適用してから PR を push する。Issue #429 の詳細は適用後に書く

## Migration Plan

1. 013 をブランチで作り、テストを通す（push はまだしない）
2. ユーザーが Supabase の SQL エディタで 013 を本番に流す
3. 本番で `groups` の RLS が有効になり、権限が取り消されたことを確かめる（Supabase の診断、`information_schema.role_table_grants`）。Realtime が届くことを確かめる
4. push して PR を作り、CI を通してマージする。#429 に経緯を書く

ロールバック: `ALTER TABLE groups DISABLE ROW LEVEL SECURITY; GRANT INSERT, UPDATE, DELETE, TRUNCATE ON groups, group_members, invitations, stock_items, render_timings TO anon, authenticated;`
