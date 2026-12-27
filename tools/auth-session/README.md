# auth-session: 認証・ログアウトの状態遷移モデル

認証の判定、リダイレクト、強制ログアウト、トークン更新を TLA+ でモデル化したもの（Issue #317、openspec change `auth-session-tla` の design.md D5）。1 つのブラウザ（タブは 1 つ）、Next.js のサーバー、Supabase Auth、抽象化した Go API の 4 者を扱う。

```sh
tools/tla/check.sh tools/auth-session            # 全設定を検査し、expect.tsv と照合する
tools/tla/check.sh --rehash tools/auth-session   # 実装と照合し直したあと、covered.tsv のハッシュを更新する
```

終了コードは 0（期待どおり）、1（判定が期待と違う）、2（判定は期待どおりだが、covered.tsv の実装ファイルが変わった）、3（検査を実行できない）。2 が出たら、変わったファイルを下の対応表と見比べ、モデルを直すか、直す必要がないと確かめてから `--rehash` する。

## 性質

| 性質 | 種類 | 意味 |
|------|------|------|
| `NoWrongLogout` | 不変条件 | 有効なセッション（`ValidSession`）の認証 cookie を、どの action も消さない |
| `EventuallySettles` | 時相 | 遷移がいずれ止まり、表示中のページでブラウザ側のセッション判定が済む（`<>[](req = "none" /\ clientChecked)`） |

`ValidSession` は、cookie が `fresh`、または `expired` でリフレッシュトークンが使えること。`StrictValidity` が真なら、`keyRevoked` でリフレッシュトークンが使える場合も含める。

`EventuallySettles` は、サーバーの処理（`Server`）、ブラウザのセッション判定（`ClientCheck`）、`/stock-items` のクライアント取得（`ClientFetch`）に弱公平性を置いて検査する。ユーザーの遷移と環境の事象は、cfg の `Max*` の回数で止まる。

## 設定と期待する判定

| 設定 | `StockItemsRoute` | `ClearCookieOnRedirect` | `KeyUnavailableStatus` | `AllowRateLimit` | `RateLimitRetryable` | `StrictValidity` | 検査する性質 | 期待 |
|------|------|------|------|------|------|------|------|------|
| `Current` | cookieOnly | TRUE | 503 | TRUE | TRUE | FALSE | `TypeOK`、`NoWrongLogout`、`EventuallySettles` | pass |
| `Incident260` | middleware | FALSE | 503 | FALSE | TRUE | FALSE | `EventuallySettles` | fail |
| `Incident309` | cookieOnly | TRUE | 401 | FALSE | TRUE | FALSE | `NoWrongLogout` | fail |
| `Incident393` | cookieOnly | TRUE | 503 | TRUE | FALSE | FALSE | `NoWrongLogout` | fail |
| `CurrentKeyRevoked` | cookieOnly | TRUE | 503 | FALSE | TRUE | TRUE | `NoWrongLogout` | fail（既知の穴、#394） |
| `NoClearCurrentRoute` | cookieOnly | FALSE | 503 | FALSE | TRUE | FALSE | `TypeOK`、`NoWrongLogout`、`EventuallySettles` | pass |

`RateLimitRetryable` は、アプリが Supabase Auth の 429 を一時障害として扱うか（`frontend/src/lib/supabaseFetch.ts` が 503 に読み替える、#393）。真なら、auth-js から見た Supabase Auth の状態（`AuthSeen`）で `rateLimited` を `down` と同じに扱う。`Incident393` は読み替える前の挙動（auth-js が 429 をそのまま受ける）。`AllowRateLimit` が偽の設定では `RateLimitRetryable` の値で判定は変わらない。

`expect.tsv` の 3 列目に、fail の設定は破れるはずの性質を 1 つ、pass の設定は検査すべき性質をカンマ区切りで書く。`check.sh` は次のように照合する。

- pass: 列に書いた性質がすべて cfg の `INVARIANT(S)` か `PROPERTY/PROPERTIES` にあること
- fail（不変条件）: TLC の `Invariant <名前> is violated` の名前が一致すること
- fail（時相の性質）: TLC は破れた時相の性質の名前を出さない（`Temporal properties were violated` だけ）。そこで、その性質が cfg のただ 1 つの `PROPERTY` であることを求め、時相の性質の破れをその性質の破れと読む。cfg に時相の性質が 2 つ以上あれば、検査せずに食い違い（終了コード 1）にする

fail を期待する設定には、破れるはずの性質だけを書く。TLC は最初に見つけた破れで止まるので、ほかの性質も書くと、別の性質の破れが先に出て食い違いになる。

上限はどの設定も `MaxNavigations = 2`、`MaxExpiries = 2`、`MaxKeyRevocations = 1`、`MaxAuthChanges = 2`、`MaxRefreshRevocations = 1`。`Current` は約 15,500 状態で、1 秒ほどで終わる。

## action と実装の対応

| action | 実装 | モデルでの扱い |
|--------|------|---------------|
| `ServeProtected`（`Middleware`） | `frontend/src/middleware.ts` の `middleware`、`frontend/src/lib/sessionOutcome.ts` の `classifySessionResult`、`frontend/src/lib/authCookie.ts` の `AUTH_TOKEN_COOKIE_PATTERN`、`frontend/src/lib/supabaseServerClient.ts` の `createSupabaseServerClient`、`frontend/src/lib/supabaseFetch.ts` の `createSupabaseFetch`、`frontend/src/app/page.tsx` | `Claims` で 3 判定。JWKS をキャッシュ済みかは毎回非決定的に選ぶ。未認証なら `/login` へ。`ClearCookieOnRedirect` が真なら cookie を消す。通したら、保護ページを表示するか、`/` なら `/stock-items` へ送る（`app/page.tsx` のサーバー側の `redirect`） |
| `ServeStockRoute` | `frontend/src/lib/authRedirects.ts` の `stockItemsLoginRedirects`（`frontend/next.config.ts` の redirects）、`middleware.ts` の `config.matcher`（`stock-items$` を除外） | cookieOnly: cookie が無いときだけ `/login`。middleware（#260 当時）: `Middleware` と同じ |
| `ServeSsr`、`GoApi` | `frontend/src/app/stock-items/getInitialStockItems.ts` の `getInitialStockItems`（cookie の読み出しは `frontend/src/lib/sessionCookie.ts`、exp は `frontend/src/lib/jwtClaims.ts`）、`backend/middleware/auth.go` の `NewJWTAuth`、`backend/middleware/keyfunc.go` の `NewKeyStoreFirstKeyfunc`、`backend/main.go`（JWKS の取得の設定） | cookie が無いか期限切れなら API を呼ばずに表示。401 なら `/auth/clear-session` へ。200 と 503 は表示。鍵を解決できないときの応答が `KeyUnavailableStatus`（`ErrSigningKeyUnavailable` → 503）。`GoApi` は fresh に 200 か `KeyUnavailableStatus`、keyRevoked に `KeyUnavailableStatus`、forged に 401（kid が JWKS にあり署名が合わない）か `KeyUnavailableStatus`（kid が未知）、expired に 401 を返す。注: Go の鍵ストアが失効前の鍵を持ったままなら、keyRevoked にも 200 を返しうるが、モデルには入れていない（cookie を消す経路が増えないため） |
| `ServeClearSession` | `frontend/src/app/auth/clear-session/route.ts` の `GET` | cookie を消して `/login` へ |
| `ServeLogin` | `middleware.ts` の `EXCLUDED_PATHS` | `/login` は middleware を通らずに表示 |
| `ClientCheck` | `frontend/src/contexts/AuthContext.tsx` の `getSession()` の effect、`frontend/src/app/login/page.tsx` の `LoginContent` の `router.push("/stock-items")`、`frontend/src/app/invite/page.tsx` の `router.push("/stock-items")`、`frontend/src/components/AuthGuard.tsx` | ページの表示後に一度だけ判定する。`/login` でセッションありなら `/stock-items` へ。保護ページでは、表示を続けるか `/stock-items` へ移るかを非決定的に選ぶ（`/invite` はグループの owner でなければ、セッションが無くても `/stock-items` へ push する）。`/stock-items` は自動で遷移しない（`AuthGuard` の `/no-group` への push はグループの扱いなので、モデルの外） |
| `ClientFetch` | `frontend/src/app/stock-items/useStockItems.ts` の `handleStaleRejection`、`frontend/src/lib/supabaseClient.ts` の `refreshAccessToken`、`frontend/src/app/stock-items/StockItemsClient.tsx` の `onAccessDenied`、`AuthContext.tsx` の `signOut` | `/stock-items` の表示後、セッションがあれば一度だけ Go API から取得する。401 なら `refreshSession()` を 1 回試す。offline（通信エラー）なら何もしない。refreshed なら取り直し、それも 401 なら signOut。denied（拒否）でも signOut。429 は `RateLimitRetryable` が真なら offline（`supabaseClient.ts` の `createBrowserClient` に `supabaseFetch.ts` を渡している）、偽なら denied。signOut は cookie を消して `/login` へ `replace` する。ただし Supabase Auth がログアウトの要求に 401・403・404 以外の失敗（通信エラー、5xx、429）を返すと、auth-js はセッションを消さない（`_signOut`、scope global）ので、cookie を残したまま `/login` へ移る |
| `Navigate` | ユーザーの操作 | `/stock-items` か保護ページを開く（`MaxNavigations` 回まで） |
| `Expire`、`RevokeKey`、`ChangeAuth`、`RevokeRefreshToken` | 環境 | 期限切れ、鍵の失効、Supabase Auth の状態の変化、リフレッシュトークンの失効（それぞれ上限まで） |

まとめた点（design.md の Risks を参照）:
- `getSession()`、`onAuthStateChange`、スライディング更新、通信が戻ったときの更新のやり直しは、`ClientCheck` 1 つにまとめた
- 「鍵を解決できない」は、Go API が非決定的に選ぶ。JWKS のキャッシュと再取得の制限は 2 段目（#400）でモデル化する
- 期限切れは `fresh` からだけ起きる（`keyRevoked` のトークンの期限切れは扱わない）
- クライアントの 401 → signOut は、実装では保存済みの古い一覧を表示しているとき（`handleStaleRejection`）だけ通る。それ以外の取得の 401 はエラー表示だけになる。モデルはどの取得でもこの経路を通りうるとしている（cookie を消す経路を広く取る側の近似）
- `RefreshDiscarded`（別タブとの競合）は扱わない
- middleware のセッション判定の 5 秒の打ち切り（`middleware.ts`、#393）と、429 の後に更新の要求を送らない期限（`supabaseFetch.ts`）は扱わない。どちらも判定不能・一時障害を増やすだけで、cookie を消す経路を増やさない

## auth-js の挙動（2.120.1）

モデルは `frontend/node_modules/@supabase/auth-js` 2.120.1 の挙動を前提にする。auth-js の版を上げる PR では、この表を見直す。

表の rateLimited は、auth-js が 429 をそのまま受けたとき（`RateLimitRetryable` が偽）の挙動。アプリは `supabaseFetch.ts` で Supabase Auth の 429 を 503 に読み替えるので、今のコード（`RateLimitRetryable` が真）では auth-js から見て down と同じになる。

| 呼び出し | cookie | Supabase Auth | 結果 |
|---------|--------|--------|------|
| middleware の `getClaims()` | none | 問わない | 未認証（データなし、エラーなし） |
| 同上 | fresh | 問わない（JWKS をキャッシュ済み） | 認証済み（手元の JWKS で検証） |
| 同上 | fresh | JWKS が未取得かキャッシュ切れ（`fetchJwk` が `/.well-known/jwks.json` を取りに行く） | up なら認証済み。down なら判定不能（`AuthRetryableFetchError`）。rateLimited なら未認証（429 は `AuthApiError`） |
| 同上 | forged | JWKS をキャッシュ済み、または取得が up | 未認証（`AuthInvalidJwtError`） |
| 同上 | forged | JWKS の取得が down / rateLimited | down なら判定不能、rateLimited なら未認証 |
| 同上 | keyRevoked | up / rateLimited | 未認証（kid はキャッシュに無いので `fetchJwk` が取りに行く。up なら鍵が見つからず `getUser()` に回って `AuthApiError`。rateLimited なら JWKS の取得が `AuthApiError`） |
| 同上 | keyRevoked | down | 判定不能 |
| 同上 | expired | up かつリフレッシュトークンが有効 | 更新して cookie を fresh にし、認証済み |
| 同上 | expired | up かつリフレッシュトークンが無効、または rateLimited | auth-js が cookie を消し、未認証 |
| 同上 | expired | down | 判定不能（cookie は残る） |
| ブラウザの `getSession()` | fresh / keyRevoked / forged | 問わない | セッションあり（`expires_at` だけを見る） |
| 同上 | expired | middleware と同じ | 更新できれば fresh。拒否なら auth-js が cookie を消してセッションなし。down なら未確認（cookie は残り、セッションは null） |
| `refreshSession()`（`refreshAccessToken`） | 問わない | up かつリフレッシュトークンが有効 / down / それ以外 | refreshed（cookie は fresh）/ offline / denied。拒否で auth-js がセッションを消すのは、アクセストークンが期限切れのときだけ |
| `signOut()`（scope global） | 問わない | up / それ以外 | セッションを消す / 消さない（ログアウトの要求が 401・403・404 以外で失敗すると、エラーを返して終わる） |

429 が拒否になるのは auth-js の素の挙動で、`lib/fetch.js` の `NETWORK_ERROR_CODES`（500〜504、520〜530）に 429 が無く、`AuthRetryableFetchError` にならないため。アプリのラッパー（`supabaseFetch.ts`）が 429 を 503 に読み替えるので、今のコードでは一時障害になる。この前提は `frontend/src/lib/supabaseFetch.authjs.test.ts` が実際の auth-js で確かめている。

## 反例の読み方

`check.sh` は TLC のログを一時ディレクトリに残し、最後の行に場所を出す。`<設定>.log` の `State N: <action 名 ...>` が反例の各手順で、その下に変数の値が並ぶ。時相の性質の反例は `Back to state N` で終わり、そこから先がずっと繰り返す（ループ）。

見る変数は `cookie`、`req`（処理中の遷移）、`loc`（表示中のページ）、`wrongLogout`。

### Incident260（#260）

```
cookie=keyRevoked, auth=up のまま
  Navigate        req=stock
  ServeStockRoute middleware が未認証と判定、cookie は残す   req=login
  ServeLogin      loc=login, req=none        ← ここに戻る
  ClientCheck     getSession() はセッションあり → req=stock
  ServeStockRoute 再び req=login
  Back to state ServeLogin
```

cookie が残る → ブラウザが自分のセッションありと判定して `/stock-items` へ戻す → middleware が再び `/login` へ送る、の繰り返し。

### Incident309（#309）

```
cookie=fresh
  ServeStockRoute cookie があるので通す       req=ssr
  ServeSsr        Go API が鍵を解決できず 401   req=clear
  ServeClearSession cookie を消す              wrongLogout=TRUE
```

### Incident393（#393）

TLC が出す最短の反例は、JWKS の取得の 429 による経路:

```
cookie=fresh, auth=rateLimited
  ServeProtected  JWKS が未取得で fetchJwk が 429、getClaims() が未認証、middleware が cookie を消す   wrongLogout=TRUE
```

JWKS の 429 を判定不能に変えたモデルでも、#393 の更新の 429 による経路で破れる:

```
cookie=expired, refreshable=TRUE, auth=rateLimited
  ServeProtected  getClaims() の更新が 429、auth-js が cookie を消す   wrongLogout=TRUE
```

### CurrentKeyRevoked（既知の穴、#394）

```
cookie=keyRevoked, refreshable=TRUE, auth=up
  ServeProtected  getClaims() が更新を試さずに未認証、middleware が cookie を消す   wrongLogout=TRUE
```

## 既知の穴

穴を塞いだら、`expect.tsv` のその設定の期待を pass に変える。

| 穴 | 設定 | Issue |
|----|------|-------|
| 鍵の失効に遭った期限内のトークンは、middleware が更新を試さずに未認証と判定する。リフレッシュトークンが有効でもログインし直しになる | `CurrentKeyRevoked` | #394 |

Supabase Auth の 429 で cookie が消える穴（#393）は、`supabaseFetch.ts` の読み替えで塞いだ。`Current` に 429 を含めて pass、読み替える前の挙動は `Incident393` が反例を出す。

## `NoClearCurrentRoute` の結果

`Current` から、middleware が `/login` へ送るときの cookie の削除（#266）だけを外した設定。結果は pass（両方の性質が成り立つ）。

いまの `/stock-items` は middleware を通らない。keyRevoked のまま `/login` に戻っても、ブラウザが `/stock-items` へ送り、SSR は Go API の 503 でページを表示して止まる。forged なら、SSR が 401 を受けて `/auth/clear-session` が cookie を消すか、クライアントの取得が 401 を受けて signOut が cookie を消す。そのため、#266 の削除は、いまは二重の守りになっている。なお、keyRevoked のトークンで `/stock-items` が 503 のまま表示されて止まるのは `Current` でも同じで、#266 の削除の有無とは関係しない（モデルはスライディング更新を `ClientCheck` にまとめているので、その更新で新しい鍵のトークンに替わる経路は表していない）。`/stock-items` を再び middleware に通すなら、この削除は必須に戻る（`Incident260` がその組み合わせ）。
