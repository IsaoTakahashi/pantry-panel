## Why

Supabase の JWT の署名鍵を失効させると、その鍵で署名された期限内のアクセストークンを持つユーザーは、リフレッシュトークンが有効でも保護ページで middleware にログアウトされる（Issue #394）。`/stock-items` では、Go API が鍵を解決できずに 503 を返し、一覧がエラーのまま止まる。アクセストークンの有効期限は長い（2026-12 時点で 48 時間）ので、期限の半分を過ぎて更新されるまで最大で約 24 時間続きうる。

鍵の失効は運用者がまれに行う操作で、Supabase が勧める手順（新しい鍵に切り替えてから、古い鍵で署名されたアクセストークンが期限切れになるのを待って失効させる）を守れば、失効した鍵で署名された有効なトークンは残らない。コードで回避する（middleware で更新を 1 回試す、503 で取り直す）より、手順を決めて記録するほうが安く、両方の症状を防げる（ユーザーと 2026-12-27 に合意）。

## What Changes

- 署名鍵を失効させる手順を仕様として定める: 新しい鍵に切り替え → アクセストークンの有効期限が過ぎるのを待つ → 古い鍵を失効。漏えいなどで待てない場合は、すぐ失効させ、利用者がログインし直すことを受け入れる
- TLA+ モデル `tools/auth-session/` の `CurrentKeyRevoked` は、手順を守らずに失効させたときの既知の挙動として、fail を期待したまま残す。README にこの判断と手順を書く
- コードの変更はない

## Capabilities

### New Capabilities

なし

### Modified Capabilities

- `ssr-session-auth`: 署名鍵を失効させる運用の手順の要件を追加する
- `auth-session-model`: 運用の手順で防ぐと決めた既知の穴（鍵の失効）は、反例を期待したまま残す要件を追加する（既存の要件は変えない。#393 の PR #432 が同じ capability の要件を直しているので、ブロックの置き換えを避ける）

## Impact

- `openspec/specs/ssr-session-auth/spec.md`、`openspec/specs/auth-session-model/spec.md`
- `tools/auth-session/README.md`
- コード、CI、依存の変更なし
