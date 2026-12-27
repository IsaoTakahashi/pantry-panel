## 1. マイグレーションとテスト

- [ ] 1.1 テストを先に書く: Supabase のロールと既定の権限（`GRANT ALL`）を再現し、4 テーブルへの `anon`・`authenticated` の書き込みが拒否されること、`groups` の SELECT が 0 行になること、`public` の全テーブルで RLS が有効なことを確かめる（013 が無い状態で失敗することを確認）
- [ ] 1.2 `backend/db/migrations/013_restrict_api_role_table_access.sql` を書く（D1〜D3、ロールバックの手順をコメントに書く）
- [ ] 1.3 既存のテストの migration の一覧に 013 を足し、`go test ./...` を通す

## 2. 本番への適用

- [ ] 2.1 コードレビューのサブエージェントで差分を見る
- [ ] 2.2 ユーザーが Supabase の SQL エディタで 013 を本番に流す
- [ ] 2.3 本番で RLS と権限を確かめ（診断、`role_table_grants`）、Realtime が届くことを確かめる

## 3. PR

- [ ] 3.1 `openspec validate` を通し、ブランチ上で archive する
- [ ] 3.2 push して PR を作り、CI を確かめる。#429 に経緯を書く
