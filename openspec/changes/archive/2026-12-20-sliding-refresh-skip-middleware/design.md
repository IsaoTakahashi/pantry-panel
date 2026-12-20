## Context

- `frontend/src/middleware.ts` の matcher は静的アセットと `/api/` 以外の全パス。`/stock-items` では `getSession()` で期限を見て、期限切れなら更新する。`/login` 等は `EXCLUDED_PATHS` で何もせず return するが、matcher には入るので middleware を経由する。
- middleware は Vercel 上で Edge として SIN で動く（Supabase edge ログの colo で確認済み）。`vercel.json` の `regions: ["hnd1"]` は効かない。
- `layout.tsx` は `getServerAuthBootstrap()` で `x-pp-authenticated` を読み、`AuthProvider` の `initialAuthenticated` にする。`AuthGuard` は `initialAuthenticated && loading` の間だけ実セッションの代わりにゲートを開く。これが、`/stock-items` の在庫が初期 HTML に入るための条件になっている（design D2/D3、`e2e/ssr-stock-items.spec.ts`）。
- `getInitialStockItems()` は cookie からアクセストークンを読み（`readAccessTokenFromCookies`）、Go API を 1 回呼ぶ。401 なら `exp` で分岐する（`readJwtExp` はこのファイル内の関数）。
- クライアントの Supabase クライアントは遅延ロードされる（`getSupabaseClient()`、#238）。`AuthContext` は `getSession()` と `onAuthStateChange` でセッションを追う。`getSession()` は期限切れなら内部で更新する。`autoRefreshToken` は期限の直前（数十秒）にしか更新しない。
- アクセストークンの有効期限は 48h（2026-12-20 変更）。

## Goals / Non-Goals

**Goals:**
- `/stock-items` の表示で middleware を経由しない（約 85ms の削減）
- 期限切れトークンの経路を、毎日使う人ならほぼ通らないようにする
- セッション cookie が無いときに、JS を待たずに `/login` へ送る今の挙動を保つ
- 期限内のトークンで在庫が初期 HTML に入る今の挙動（D2/D3）を保つ

**Non-Goals:**
- ほかの保護ルート（`/`・`/invite`・`/no-group`）の middleware を変えること
- middleware を Node（`proxy.ts`）へ移すこと（hnd1 で動くか未確認。別の実験として扱う）
- Go API・Supabase の設定の変更（有効期限は変更済み）
- 期限切れの回でも在庫を初期 HTML に入れること（ユーザー了承済みのトレードオフ）

## Decisions

### D1: matcher から `/stock-items`（完全一致）だけを外す

matcher の正規表現の否定先読みに、`stock-items` の完全一致を足す（`stock-items$` のような、末尾まで一致する形にする。`/stock-items/...` の子パスや、`/stock-itemsx` のような別パスは外さない）。matcher の挙動は `next/experimental/testing/server` の `unstable_doesMiddlewareMatch` で単体テストする。

middleware 内の `/stock-items` 用 `getSession()` 分岐（`STOCK_ITEMS_PATH`、`useGetSession`）は到達しなくなるので削除する。

- 代替案: middleware の先頭で `/stock-items` なら即 return する。→ 却下。コストは middleware の呼び出しそのもの（SIN を経由すること）で、コード内で早く return しても消えない。

### D2: セッション cookie が無いときのリダイレクトは `next.config.ts` の `redirects` で行う

`redirects()` に `source: "/stock-items"`、`destination: "/login"`、`permanent: false` の規則を置き、`missing` に `sb-{ref}-auth-token` と `sb-{ref}-auth-token.0` の 2 つの cookie を並べる。`{ref}` は `NEXT_PUBLIC_SUPABASE_URL` のホスト名の先頭のラベルから、ビルド時に組み立てる。Next の `missing` は「どれも存在しないときだけ一致」（`prepare-destination.js` の `!missing.some(...)`）なので、どちらかの cookie があれば規則は一致しない。`NEXT_PUBLIC_SUPABASE_URL` が未設定のとき（認証無効のローカル開発）は規則を置かない。

redirects は Vercel のルーティング層で評価されるので、関数も middleware も起動しない。`unstable_getResponseFromNextConfig` で単体テストする。

- 代替案 1: middleware の matcher の `missing` 条件で、cookie が無いときだけ middleware を動かす。→ 却下。matcher はビルド時に静的に解析される値しか書けず、環境ごとに異なるプロジェクト ID（E2E は別プロジェクト）を埋め込めない。
- 代替案 2: page で `redirect("/login")` する。→ 却下。本番のストリーミング応答では 3xx にならず、200 + HTML 内のリダイレクトになり、JS が要る（既存の注意事項）。

cookie はあるが中身が壊れている・アクセストークンが読めない場合は、この規則では送らない。page は在庫なしで描画し、クライアントがセッションを確定できなければ `AuthGuard` がログインへの導線を出す（今の、middleware が fail open した場合と同じ）。

### D3: `x-pp-authenticated` を廃止し、`getServerAuthBootstrap()` が cookie から判定する

`getServerAuthBootstrap()` は、`readAccessTokenFromCookies()` でアクセストークンを読み、`exp` が現在時刻より後なら `initialAuthenticated: true` にする。ヘッダーは読まない。middleware はヘッダーの削除・付与をやめる。

- ほかの保護ルートでの同等性: middleware が `getClaims()` で無効と判定したリクエストは `/login` へリダイレクトされ、layout まで届かない。middleware がトークンを更新した場合は、更新後の cookie がリクエストに書き戻されて（`request.cookies.set` + `NextResponse.next({ request })`）layout の `cookies()` から見えるので、判定は今と同じになる。
- `/login` 等の `EXCLUDED_PATHS`: 今は常に `false` だが、cookie 判定では期限内のセッションがあれば `true` になる。`initialAuthenticated` を使うのは `AuthGuard` だけで、これらのページは `AuthGuard` を使っていないので、見た目は変わらない（実装時に確認する）。
- 代替案: ヘッダーを残し、middleware が動かないパスだけ cookie で判定する。→ 却下。layout は「middleware が動いたか」を安全に知る手段が無く、`/stock-items` で偽装したヘッダーを信じてしまう。

`readJwtExp` は `getInitialStockItems.ts` から `frontend/src/lib/` の共有関数へ移し、`iat` も返せるようにする（D5 でも使う）。

### D4: SSR は期限切れのトークンで Go API を呼ばない

`getInitialStockItems()` は、アクセストークンを読んだあと `exp` を見て、期限切れなら Go API を呼ばずに `null` を返し、取得しなかったことをログに残す。`exp` を読めないトークンは、今までどおり Go API を呼ぶ（トークンの正否は Go API が決める）。401 の分岐（期限内 → `/auth/clear-session`、期限切れ → `null`）は、期限が Go API の呼び出し中に切れた場合のために残す。

- 効果: 無駄な 401 の往復（30〜50ms）を省き、期限切れの回でも HTML を早く返す。

### D5: スライディング更新は `AuthContext` に置く

`AuthContext` に次の処理を足す。

- 判定: アクセストークンの `iat`・`exp` から、`now - iat >= (exp - iat) / 2` なら更新が必要とする。`iat` か `exp` が読めなければ更新しない。
- 契機: 最初の `getSession()` が解決したあと、`document.visibilityState` が `visible` に変わったとき。
- 実行: `requestIdleCallback`（無ければ `setTimeout`）で描画のあとに回し、`client.auth.refreshSession()` を呼ぶ。実行中は重ねて呼ばない（ただし 30 秒たっても解決しなければ実行中の扱いを解除する）。失敗は握りつぶす（supabase-js が状態を管理し、次の契機で再試行される。失敗は最低間隔の対象にしない）。
- 最低間隔: 端末の時計が寿命の半分以上進んでいると、発行直後のトークンも「半分過ぎ」と判定され、更新→`TOKEN_REFRESHED`→更新…とループしうる。そこで、更新が成功した時刻（端末の `Date.now()`、ページの寿命の間だけ ref に保持）から、`max((exp - iat) / 2, 10 分)` が経つまでは再実行しない。
- 更新が成功すると `onAuthStateChange`（`TOKEN_REFRESHED`）が来て、既存の処理がセッションを差し替える。新しいトークンでグループを取り直す（1 日 1 回程度の `GET /api/groups/me` 増加）。一方、在庫一覧はトークンの値が変わっただけでは取り直さない: `useStockItems` はトークンを ref で持ち、取得 effect の依存は「トークンがあるか（boolean）」・グループ・retry だけにする。書き込み後の再取得と Realtime 経由の再取得は ref から最新のトークンを読む。これにより、更新で一覧が "Loading..." に戻らず、全件の取り直しも起きない（「更新は在庫の描画を待たせない」の担保）。
- 期限切れで起動した場合は、最初の `getSession()` が内部で更新するので、その後の判定では「発行直後」となり二重には更新しない。
- 判定を純粋関数にして、時刻を引数で渡して単体テストする。
- 表示に戻ったときの判定はセッションがある場合だけ行う。一時的な障害で更新に失敗し、クライアントのセッションが `null` になった場合の再試行は再読み込みに任せる（今と同じ）。
- テストは単体テストと、マージ後の Supabase edge ログでの確認で行う。ブラウザの時刻を進める E2E は作らない（e2e-design.md S-11 の案 A）。

- 代替案: Service Worker で定期的に更新する。→ 却下。iOS の PWA では定期的なバックグラウンド実行ができない。

### D6: 観測性

`/stock-items` では middleware の `Server-Timing: claims` が無くなる。`getInitialStockItems` の既存のログ（`readAccessTokenFromCookies;dur=`、`fetchStockItems;dur=`）に、期限切れで取得しなかったことを表すログを足す。本番の効果は Vercel ログの `fetchStockItems` と、Supabase edge ログの refresh の UA（`Vercel Edge Functions` が減ること）で確かめる。

## Risks / Trade-offs

- [期限切れの回は初期 HTML に在庫が入らない] → スライディング更新と有効期限 48h により、48h 以上開かなかったときだけに限られる。了承済み。
- [cookie 名の組み立てを誤ると、ログイン済みのユーザーが `/login` へ飛ばされる] → 単体テスト（分割なし・`.0` だけ・両方なし）と、E2E（ログイン済みで `/stock-items` が表示されること）で守る。`/login` はログイン済みなら `/stock-items` へ戻すので、ループにならないかも E2E で確かめる。
- [Supabase の cookie 名の形式が将来変わる] → `@supabase/ssr` の更新時に D2 の規則が効かなくなる。cookie が無いときの `/login` へのリダイレクトは E2E で検出できる。
- [裏での更新と、他タブでの更新が重なる] → supabase-js はブラウザのロックで更新を直列化する。実行中フラグで同じタブ内の重複も防ぐ。
- [`initialAuthenticated` の意味が、ほかの保護ルートで「署名検証済み」から「cookie が期限内」に弱まる] → 認可の根拠ではない（UX の初期状態のみ）ことは変わらない。無効なトークンは middleware の `getClaims()` で `/login` へ送られ、layout まで届かない。

## Migration Plan

1. この change をマージすると、Vercel のデプロイで反映される。Go API・DB の移行は無い。
2. ロールバックは revert のみで済む（cookie の形式も Supabase の設定も変えない）。
3. マージ後に本番で計測する（`/stock-items` の TTFB、全件表示時間、Supabase edge ログの refresh の呼び出し元）。

## Open Questions

- （なし）
