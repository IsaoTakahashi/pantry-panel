## Why

「アクセスから在庫が表示されるまで」を 10 倍速くする取り組み（#360）には、実ユーザーの基準値が要る。Speed Insights の LCP・FCP・TTFB は Plus 契約がないと見られず（#359 参照）、LCP は Safari（主対象の iPhone PWA）にも無い。計測値を自前で集めて保存する。

## What Changes

- `/stock-items` の初回表示で、起点（`performance.timeOrigin`）から `first-contentful-paint` までの時間と、Navigation Timing の `responseStart` / `responseEnd` を計測する。
- 計測値を Go API の新エンドポイント `POST /api/render-timings` に `fetch`（`keepalive: true`、認証ヘッダー付き）で送る。
- Go API が検証して Supabase の新テーブル `render_timings` に保存する。ユーザー ID・グループ ID・URL・UA 文字列は保存しない。
- デバイス区分（モバイル/デスクトップ）、PWA（standalone）か、Service Worker が制御しているかを一緒に保存する。
- p50 / p75 を SQL で出せるビューまたはクエリを docs に残す。

## Capabilities

### New Capabilities
- `render-timing-rum`: `/stock-items` の初回表示時間を実ユーザーから収集し、保存して集計できること。

### Modified Capabilities

なし。

## Impact

- フロント: `frontend/src/` に計測フックと送信処理を追加し、`StockItemsClient` から呼ぶ。
- バックエンド: `backend/handler`、`backend/repository`、`backend/main.go` に新エンドポイントを追加する。
- DB: `backend/db/migrations/012_create_render_timings.sql`。本番への適用は Supabase SQL Editor で手動（`docs/operations.md`）。マージ前後に人手の作業が要る。
- 新しい依存パッケージはなし。
