## Context

- auth-js（`frontend/node_modules/@supabase/auth-js` 2.120.1）は、`lib/fetch.js` の `handleError` で、通信エラーと `NETWORK_ERROR_CODES`（500〜504、520〜530）だけを `AuthRetryableFetchError` にする。429 は `AuthApiError` になる。
- `_callRefreshToken` は、`AuthRetryableFetchError` でない失敗のとき、アクセストークンが期限切れなら `_removeSession()` でセッション（cookie）を消す。`getClaims()` の JWKS 取得（`fetchJwk`）で 429 を受けると `AuthApiError` が返り、middleware の `classifySessionResult` は未認証と判定して cookie を消す。
- 最新の auth-js 2.121.0 でも `NETWORK_ERROR_CODES` に 429 は無い。版を上げても直らない。
- supabase-js は `createClient(url, key, { global: { fetch } })` の `fetch` を、auth クライアント（`_initSupabaseAuthClient`）にもそのまま渡す。`@supabase/ssr` の `createBrowserClient`・`createServerClient` も同じオプションを受け取る。
- アプリで Supabase クライアントを作るのは `frontend/src/lib/supabaseClient.ts`（ブラウザ、`createBrowserClient`）と `frontend/src/lib/supabaseServerClient.ts`（middleware・Route Handler、`createServerClient`）の 2 か所。`frontend/src/lib/warmSession.ts` はウォームアップ用のサービスユーザーで、利用者のセッションとは関係しない。

## Goals / Non-Goals

**Goals:**
- Supabase Auth の 429 で、有効なリフレッシュトークンや期限内の正しいトークンを持つユーザーをログアウトさせない（middleware、ブラウザの `getSession()`、`refreshAccessToken()` のすべて）
- 読み替えたことがログで分かる
- TLA+ モデルで、429 を含めても `NoWrongLogout` と `EventuallySettles` が成り立つことを CI で検査する

**Non-Goals:**
- 429 のときに `Retry-After` を見てアプリが再試行すること（案 C。必要になったら別の Issue にする）。auth-js 自身の再試行は D4 で抑える
- Go API の JWKS 取得（`backend/main.go`）。鍵を解決できないときはすでに 503 を返している
- 鍵の失効（#394）、JWKS キャッシュのモデル化（#400）
- auth-js への上流の報告（任意。この change の完了条件にはしない）

## Decisions

### D1: fetch を包んで 429 を 503 に読み替える（案 A、ユーザー承認済み）

`frontend/src/lib/` に、fetch を包む関数を新しく置く（例: `supabaseFetch.ts` の `createSupabaseFetch(supabaseUrl, baseFetch?)`）。返す関数は次のように振る舞う。

- 要求の URL が `<supabaseUrl>/auth/v1/` で始まり、応答の状態が 429 のとき: 本文とヘッダーを保ったまま、状態を 503 にした `Response` を返す。`statusText` は元が 429 と分かるもの（例: `"Service Unavailable (rate limited: 429)"`）にする
- それ以外: 元の応答をそのまま返す。例外もそのまま投げる
- 読み替えたとき、`console.warn` で 1 行残す。内容は元の状態 429、要求のパス（クエリは除く。`grant_type` 以外にトークンは載らないが、念のためパスだけにする）、`Retry-After` があればその値。トークンや本文は出さない
- URL は `string`・`URL`・`Request` のどれでも渡ってくるので、すべて扱う。前方一致は `supabaseUrl` の末尾の `/` の有無に左右されないようにする

ブラウザ（`createBrowserClient(url, key, { global: { fetch } })`）とサーバー（`createServerClient(url, key, { cookies, global: { fetch } })`）の両方に渡す。

auth-js は、503 の本文が JSON として読めればそのメッセージで、読めなければ `statusText` で `AuthRetryableFetchError` を作る。どちらでも一時障害になる。

**ほかの案:**
- B: `classifySessionResult` で 429 を判定不能に足す。auth-js が cookie を消した後なので、その取り消しも必要になる。ブラウザ側には効かない
- C: 429 で `Retry-After` を見て再試行する。middleware の応答が待たされる。429 が続けば A と同じ扱いが要るので、A の上に足す拡張になる

### D2: 読み替えの範囲は Supabase Auth だけ

Realtime・REST・Storage の 429 は、セッションを消す経路に関係しない。応答を変えると呼び出し側の扱い（再試行など）を変えてしまうので、読み替えない。

### D4: 429 を受けたら、しばらくトークンの更新を送らない

auth-js は、トークンの更新（`_refreshAccessToken`）が `AuthRetryableFetchError` で失敗すると、200・400・800 ms… の間隔で、`AUTO_REFRESH_TICK_DURATION_MS`（30 秒）に収まるまで再試行する。429 を 503 に読み替えるだけでは、1 回の更新で `/token` に約 8 回、約 25 秒かけて要求し、制限中のエンドポイントへの要求を増やす。JWKS の取得（`fetchJwk`）と `/user` は再試行しない。

- ラッパーは、`/auth/v1/token?grant_type=refresh_token` への要求が 429 で返ったら、モジュールの変数に「送らない期限」を記録する。期限は `max(Retry-After, 30 秒)` 後とし、上限は 120 秒にする（30 秒は auth-js の再試行の窓。それより短いと、同じ更新の再試行が制限中に要求を出す）。`Retry-After` は秒数の形だけ読み、読めなければ 30 秒にする
- 期限までは、`grant_type=refresh_token` の要求をネットワークに出さず、503 の応答（`statusText` は元が 429 と分かるもの）をすぐ返す。warn は期限を記録したときに 1 回だけ出し、送らなかった要求ごとには出さない
- ほかの Auth の要求（JWKS、`/user`、ログイン、ログアウト、PKCE の交換）は止めない
- 変数はブラウザではタブごと、サーバーでは実行インスタンスごとになる。インスタンスをまたいだ共有はしない。サーバーでは、1 人の 429 で同じインスタンスのほかのユーザーの更新も止まる。Supabase Auth の更新の回数制限は IP 単位で、サーバーからの要求は送信元の IP を共有するので、ほかのユーザーも同じ制限を受けていると見て受け入れる（止まっている間は判定不能として通すので、ログアウトにはならない）
- テストのため、期限を消す関数を公開する（テストからだけ使う）

### D5: middleware の `getClaims()` に上限時間を設ける

D4 があっても、再試行の間隔の待ち（合計約 25 秒）は残る。今の Supabase Auth の 5xx でも同じ待ちが起きる。Vercel の middleware には応答時間の上限があるので、middleware の `getClaims()` を 5 秒で打ち切る。

- 5 秒を超えたら、判定不能（`undetermined`）として通す。リダイレクトも cookie の書き換えもしない。warn を 1 行残す
- 打ち切った後に auth-js の再試行が成功すると、リフレッシュトークンは入れ替わったのに、新しいトークンは cookie に書かれない。その後、古いリフレッシュトークンが使い回しの猶予（Supabase の既定で 10 秒）を過ぎて使われると、セッションごと失効する。これを防ぐため、`createSupabaseServerClient` に `AbortSignal` を渡せるようにする。ラッパーは、signal が中断された後の Auth への要求をネットワークに出さずに 503 を返す。送信中の要求には signal を渡して中断する。middleware は打ち切るときに中断する
- 中断の時点ですでにサーバーに届いていた要求の応答は失われうる。ここは残るリスクとして受け入れる（打ち切りは 5 秒の要求が終わらないときだけで、まれ）
- `/auth/callback` は signal を渡さず、今の挙動のまま

### D3: TLA+ モデルは「アプリが 429 を一時障害として扱うか」を定数で表す

`tools/auth-session/model/AuthSession.tla` に定数 `RateLimitRetryable` を足す。真なら、auth-js から見た Supabase Auth の状態で `rateLimited` を `down` と同じに扱う（`Refresh`、`JwksFetch`、`Claims` の keyRevoked、`CookieAfterSignOut`）。

- `Current`: `AllowRateLimit = TRUE`、`RateLimitRetryable = TRUE`。`TypeOK`、`NoWrongLogout`、`EventuallySettles` で pass を期待する（今のコードは 429 を受けうるので、現行の設定に含める）
- `CurrentRateLimit` は `Incident393` に改名する: `AllowRateLimit = TRUE`、`RateLimitRetryable = FALSE`。`NoWrongLogout` で fail を期待する（過去の挙動の再現）
- ほかの設定は `RateLimitRetryable = TRUE` を足すだけ（`AllowRateLimit = FALSE` なので判定は変わらない）
- `covered.tsv` に `frontend/src/lib/supabaseServerClient.ts` と新しいラッパーのファイルを足し、`.github/workflows/formal.yml` の paths にも足す（`tools/tla/test.sh` が両者の一致を検査する）。`supabaseClient.ts` は変わるので `--rehash` する
- README の設定の表、action と実装の対応、auth-js の挙動の表を直す。429 が拒否になるのは auth-js の素の挙動で、アプリのラッパーが 503 に読み替える、と書く

## Risks / Trade-offs

- [auth-js が 503 を一時障害として扱わなくなる] → 単体テストで、ラッパーを通した 429 が auth-js の `isAuthRetryableFetchError` に当たることを、実際の auth-js（`AuthClient` か `createClient` の auth）で確かめる。版を上げたときにこのテストが落ちて気づける
- [ログ上は 503 に見える] → 読み替えのたびに warn を出し、`statusText` にも 429 を残す
- [429 の最中にログアウトすると cookie が残る] → `signOut()`（scope global）は、ログアウトの要求が一時障害で失敗するとローカルのセッションを消さない。読み替え後は、期限切れのトークンでの 429 の最中のログアウトも同じになり、cookie が残ったまま `/login` に移る。今の 5xx・オフラインと同じ挙動なので受け入れる
- [ブラウザは 429 が収まってもしばらく更新しない] → auth-js は失敗した更新の結果を 60 秒（`REFRESH_FAILURE_COOLDOWN_MS`）保持する。D4 の期限と合わせて、最大 120 秒ほど更新が遅れる。仕様の「次の機会に再試行」の範囲
- [サーバーで更新を止めている間、期限切れのユーザーは 5 秒待つ] → D4 の期限は実行インスタンスで 1 つなので、その間、同じインスタンスで期限切れのアクセストークンを持つユーザーは全員、middleware の上限の 5 秒を待ってから判定不能として通される（ラッパーの 503 はすぐ返るが、auth-js は再試行の間隔を待ち続ける）。429 はまれで続いても 120 秒まで、ログアウトもしないので受け入れる。期限中は `getClaims()` を飛ばす案も考えたが、必要になったら別の Issue にする
- [middleware の打ち切りで、更新の結果を捨てる] → D5 のとおり、打ち切った後は要求を出さない。打ち切りの瞬間に届いていた要求だけが残るリスク
- [429 が長く続くと、期限切れのトークンのまま判定不能が続く] → 既存の fail open と同じ扱い。`/stock-items` は Go API が 401 を返し、クライアントの `refreshAccessToken()` が `offline` になって、通信が戻る契機・画面復帰で再試行される。ログアウトよりは良い
- [middleware の fail open が増える] → 429 は Supabase Auth の制限で、トークンが無効という意味ではない。保護ページの中身は Go API が独立に認可するので、データが漏れることはない
