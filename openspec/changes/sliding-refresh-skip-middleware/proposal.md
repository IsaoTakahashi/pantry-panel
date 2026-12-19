## Why

2026-12-19 の本番計測で、`/stock-items` の表示を遅くしている原因が 2 つ見つかった（Issue #362）。

- middleware（Edge）はシンガポール（SIN）で動いている。middleware を経由するだけで、自前のコードがほぼ 0ms でも約 85ms かかる。`/login`（CDN HIT）の TTFB は約 100ms で、middleware の対象外の `/favicon.ico` は 10〜23ms だった。
- アクセストークンが期限切れのとき、middleware が SIN から東京の Supabase Auth を呼んでトークンを更新する。全件表示は中央値 651ms で、通常時は 252ms だった。Auth 自体の処理は 10〜20ms で、残りは SIN と東京の往復。実ユーザーは 1 日 1 回程度この経路を通る。

ユーザーの目的は、ログイン済みで在庫が表示されるまでの時間を短くすること。あわせて、アクセストークンの有効期限を 24h から 48h に延ばした（2026-12-20、Supabase の設定。この change のコードとは別に実施済み）。

## What Changes

- `/stock-items`（完全一致）を middleware の matcher から外す。middleware の `/stock-items` 用の `getSession()` 分岐は使われなくなるので削除する
- セッション cookie が無い状態での `/stock-items` へのアクセスは、`next.config.ts` の `redirects`（`missing` の cookie 条件）で `/login` へリダイレクトする。JS の実行を待たずにサーバー側で `/login` へ送る今の挙動は保つ
- **BREAKING（内部契約）**: `x-pp-authenticated` ヘッダーを廃止する。Server Component（`layout.tsx`）は、セッション cookie から読めるアクセストークンが期限内かどうかで初期の認証状態を決める（署名は検証しない。今の `/stock-items` の判定と同じ強さ）
- `/stock-items` の SSR は、アクセストークンが期限切れなら Go API を呼ばずに初期在庫なしで描画する。クライアントがトークンを更新して在庫を取得する
- クライアントは、起動時と画面に戻ったときに、アクセストークンの発行から有効期限の半分以上たっていれば、描画を妨げない形で裏でトークンを更新する（スライディング更新）。毎日開いていれば、期限切れの経路を通らなくなる
- `/`・`/invite`・`/no-group` など、ほかの保護ルートの middleware（`getClaims()`）は今のまま

## Capabilities

### New Capabilities

（なし）

### Modified Capabilities

- `ssr-session-auth`: `/stock-items` を middleware の対象から外す。セッション cookie が無いときの `/login` へのリダイレクトは、ルーティングのリダイレクト規則が担う。`x-pp-authenticated` を廃止し、Server Component が cookie から初期の認証状態を決める。期限切れのトークンは SSR で Go API に送らず、クライアントが更新する。クライアントのスライディング更新を追加する
- `stock-items-ssr-prefetch`: 「SSRは初期HTMLに実データを埋め込む」を、アクセストークンが期限内の場合に限る。「区間ごとの所要時間を観測可能にする」を、middleware でのセッション判定が無くなった構成に合わせて更新する
- `auth-guard`: `initialAuthenticated` の意味を「サーバーがセッション cookie から期限内のトークンを読めた」に変え、未ログイン時のサーバー側リダイレクトの担い手にルーティングのリダイレクト規則を加える

## Impact

- コード: `frontend/src/middleware.ts`（matcher、`/stock-items` 分岐と `x-pp-authenticated` の削除）、`frontend/next.config.ts`（redirects）、`frontend/src/lib/serverAuthBootstrap.ts`、`frontend/src/app/stock-items/getInitialStockItems.ts`、`frontend/src/contexts/AuthContext.tsx`（スライディング更新）、JWT の `exp`/`iat` を読む小さな共有関数、関連するテストと E2E
- Go API・DB: 変更なし
- Supabase: この change では設定を変えない。アクセストークンの有効期限は 2026-12-20 に 48h（172800）へ変更済み。スライディング更新のしきい値はトークン自身の `iat`/`exp` から計算するので、有効期限を変えてもコードの変更は要らない
- 運用・計測: マージ後、本番で `/stock-items` の TTFB と全件表示時間を計測する。Supabase edge ログで、UA `Vercel Edge Functions` からのトークン更新がほぼ無くなり、ブラウザからの更新に置き換わることを確かめる
- トレードオフ: まれに期限切れのまま開いた場合（48h 以上開かなかったとき）は、初期 HTML に在庫が入らず、クライアントでの更新と取得になる（デスクトップで推定 550〜600ms、モバイルでは 1 秒前後になりうる）。毎回の表示から約 85ms を削ることと引き換えに受け入れる（ユーザー了承済み、2026-12-19）

## ユーザーシナリオとテスト設計

シナリオが 6 件以上（14 件）のため、[`e2e-design.md`](./e2e-design.md) に切り出している（#350 で削除される前の `.claude/rules/testing.md` の基準）。

内訳は、E2E を使わないものが 6 件（Unit の S-5・S-10・S-11・S-12・S-14 と、コードの確認だけの S-13）、E2E Mock を含むものが 8 件（新規 5 件: S-1・S-3・S-6・S-7・S-8、既存の更新・流用 3 件: S-2・S-4・S-9）。E2E Preview は使わない。新しい E2E は、S-1 を除き e2e-preview でもそのまま動く（S-1 は preview で不安定なら skip する）。期限切れ・refresh token 無効・一時障害・チャンク分割の cookie は、新しくサインインしたセッションを加工して mock 環境で作る（作り方は e2e-design.md の「E2E で状態を作る方法」）。
