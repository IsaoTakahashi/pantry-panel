---
paths:
  - "backend/**"
---
# Backend

- 本番 Lambda は IPv6 outbound 非対応なので、DB には Supavisor Session Pooler（IPv4）で接続する。Direct Connection（IPv6 only）は本番で使えない。
- マイグレーション（`backend/db/migrations/*.sql`）は Supabase の SQL Editor で手動適用している。Supabase 固有機能（`supabase_realtime` publication、`anon` ロール）を使う SQL は、ローカル・CI の Postgres でも通るよう `DO $$ IF EXISTS ... $$` でガードする。
- Lambda Function URL の resource policy から `lambda:InvokeFunction` を削除しない。LWA 経由の起動では `lambda:InvokeFunctionUrl` と `lambda:InvokeFunction` の両方（Principal `*`）が必要で、片方を消すと `/health` が 403 になる（Issue #163 で削除→ロールバック済み）。
- デプロイ・手動運用の手順は `docs/operations.md` を参照。
