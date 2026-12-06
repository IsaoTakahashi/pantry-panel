# Overview

```
[Supabase Auth (Google OAuth)] ── JWT（cookie、@supabase/ssr）
        ▼
[Next.js (Vercel)] ──────────────────────► [Supabase Realtime]
        │ Authorization: Bearer <JWT>              ▲
        ▼                                          │
[Go Echo API (AWS Lambda + LWA)]                   │
   JWT 検証（Supabase JWKS）+ アクティブグループ所属チェック
        │ Supavisor Session Pooler（IPv4）           │
        ▼                                          │
[Supabase Postgres] ── RLS でグループ単位に分離 ──────┘
```

- データは**グループ**（家族）単位で分離する。
- リアルタイム同期は Frontend が Supabase Realtime を直接購読する。Backend は REST のみで、リアルタイム経路に関与しない。
- `frontend/src/learning/` と `backend/learning/`（`-tags=learning`）は自前 WebSocket + LISTEN/NOTIFY の学習実装。本番には載せない。
