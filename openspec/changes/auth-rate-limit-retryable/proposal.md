## Why

Supabase Auth が 429（回数の制限）を返すと、auth-js（2.120.1、最新の 2.121.0 も同じ）はそれを「更新の拒否」として扱い、期限切れのアクセストークンを持つユーザーのセッション cookie を消す。リフレッシュトークンは有効で、制限が解ければ更新できたはずのユーザーがログインし直しになる（Issue #393）。middleware の `getClaims()` が JWKS を取りに行って 429 を受けた場合は、期限内の正しいトークンでも未認証と判定され、cookie が消される。#317 の TLA+ モデル（`tools/auth-session/`）の設定 `CurrentRateLimit` が、この手順を反例として出している。

## What Changes

- Supabase クライアント（ブラウザ用の `createBrowserClient`、サーバー用の `createServerClient`）に、fetch を包んだ関数を渡す。Supabase Auth（`<SUPABASE_URL>/auth/v1/`）への要求が 429 で返ったら、503 の応答に読み替える。auth-js は 503 を一時障害（`AuthRetryableFetchError`）として扱うので、セッションを消さない
  - middleware の `getClaims()` は既存の `classifySessionResult` で「判定不能」になり、リダイレクトも cookie の削除もしない（fail open）
  - ブラウザの `getSession()` はセッションを残す。`refreshAccessToken()` は `denied` ではなく `offline` を返し、ログアウトに進まない
- 更新の要求が 429 で返ったら、30 秒以上（`Retry-After` に従い、上限 120 秒）は更新の要求を送らない。auth-js の再試行が制限中のエンドポイントへの要求を増やさないようにする
- middleware のセッション判定に 5 秒の上限を設け、超えたら判定不能として通す。打ち切った後は、そのリクエストから Supabase Auth に要求を送らない（更新が後から成功して新しいリフレッシュトークンを捨てるのを防ぐ）
- 読み替えたことをログに残す（元の状態 429、要求のパス、`Retry-After`）。ログ上で 503 の一時障害と区別できるようにする
- TLA+ モデル `tools/auth-session/` を修正後の挙動に合わせる。429 を一時障害として扱う設定で `NoWrongLogout` が成り立つことを検査し、修正前の挙動は過去の事故の設定として反例を出し続ける

## Capabilities

### New Capabilities

なし

### Modified Capabilities

- `ssr-session-auth`: Supabase Auth の 429 を一時障害として扱い、セッションを消さない要件を追加する
- `auth-session-model`: 既知の穴 #393 を塞いだので、現行の挙動を表す設定に 429 を含める。修正前の挙動は過去の事故を再現する設定として残す

## Impact

- `frontend/src/lib/supabaseClient.ts`、`frontend/src/lib/supabaseServerClient.ts`、新しい fetch のラッパー（`frontend/src/lib/` 配下）
- `tools/auth-session/`（モデル、設定、`expect.tsv`、`covered.tsv`、README）、`.github/workflows/formal.yml` の paths
- Supabase Realtime・REST（`/rest/v1/`）・Storage への要求は読み替えない。Go API と `warmSession.ts`（ウォームアップ用のサービスユーザー）は対象外
- 依存の追加なし

## ユーザーシナリオとテスト設計

フロントエンド（fetch のラッパー、Supabase クライアントの生成、middleware、`refreshAccessToken()`）だけの変更。バックエンドシナリオはない。シナリオは 7 件あるが、どれも vitest で書き、E2E を含まないので `e2e-design.md` には切り出さない。

| ID | 手段 | シナリオ | 確かめること |
|----|------|---------|-------------|
| S-1 | Frontend Unit（ラッパーのテスト。例: `supabaseFetch.test.ts`） | スタブの fetch を包んだラッパーに次を渡す。(a) `<URL>/auth/v1/token?grant_type=refresh_token` への要求が 429（本文 JSON、`Retry-After: 30`）で返る。(b) `/rest/v1/`・`/storage/v1/`・Supabase 以外の URL への要求が 429 で返る。(c) `/auth/v1/` への要求が 200・400・500 で返る。(d) URL を string・`URL`・`Request` で渡す。`supabaseUrl` の末尾に `/` がある場合とない場合を試す。(e) スタブが例外を投げる | (a) 503 が返る。本文とヘッダーは元のままで、`statusText` から元が 429 だと分かる。warn が 1 回出て、`429`・パス・`Retry-After` の値を含み、クエリ・トークン・本文を含まない。(b)(c) 元の応答がそのまま返り、warn は出ない。(d) どの形でも (a) と同じ判定になる。(e) 同じ例外がそのまま投げられる |
| S-8 | Frontend Unit（S-1 と同じファイル、偽の時計） | (a) `grant_type=refresh_token` の要求が 429（`Retry-After` なし）で返った後、29 秒後と 31 秒後に同じ要求を送る。(b) `Retry-After: 90` の 429 の後、89 秒後と 91 秒後。(c) `Retry-After: 600` の 429 の後、119 秒後と 121 秒後。(d) 429 の後の期限内に、JWKS・`/user`・`grant_type=pkce` の要求を送る。(e) JWKS の 429 の後に更新の要求を送る | (a)(b)(c) 期限内はスタブの fetch が呼ばれずに 503 が返り、期限を過ぎるとスタブが呼ばれる。warn は最初の 429 の 1 回だけ。(d) スタブが呼ばれる。(e) 期限は記録されず、スタブが呼ばれる |
| S-9 | (a) Frontend Unit（S-1 と同じファイル）。(b) Frontend Integration（S-4 と同じファイル、偽の時計） | (a) `AbortSignal` を渡したラッパーで、中断前・中断後に Auth の要求を送る。送信中に中断する。(b) 期限切れのトークンの cookie で `/invite` を開き、`/auth/v1/token` が 503 を返し続ける（auth-js が再試行する） | (a) 中断前はスタブが呼ばれ、signal が渡る。中断後はスタブが呼ばれずに 503 が返る。Auth 以外の URL は signal の影響を受けない。(b) 5 秒で 307 でない応答が返り、cookie を書き換える `Set-Cookie` がない。打ち切った後、時計を 30 秒進めてもスタブへの `/token` の要求は増えない |
| S-2 | Frontend Unit（実際の auth-js。`@supabase/supabase-js` の `AuthClient` に、テストが持つメモリのストレージと fetch を渡す） | 期限切れのアクセストークンと有効なリフレッシュトークンのセッションをストレージに入れておき、`refreshSession()` を呼ぶ。`/auth/v1/token` は 429 を返す。(a) ラッパーを通す。(b) ラッパーを通さない | (a) 返る error に `isAuthRetryableFetchError` が当たり、ストレージにセッションが残る。スタブが受けた `/token` の要求の数も確かめる（下の注を参照）。(b) error は status 429 の `AuthApiError` になり、ストレージからセッションが消える |
| S-3 | Frontend Unit（`supabaseClient.test.ts`、`supabaseServerClient.test.ts`） | `createBrowserClient`・`createServerClient` のモックに渡された `options.global.fetch` を取り出し、Auth の URL に 429 を返すスタブの下で呼ぶ | どちらも 503 が返る。オプションの形を見るのではなく、渡された fetch の振る舞いを確かめる。サーバー側は `cookies` もこれまでどおり渡っていることを確かめる |
| S-4 | Frontend Integration（新しいファイル。例: `middleware.ratelimit.test.ts`。`@supabase/ssr` は実物を使い、`globalThis.fetch` をスタブにする） | 期限切れのアクセストークンと有効なリフレッシュトークンの cookie（`buildSessionCookies`）を持って `/invite` を開く。`/auth/v1/token` は 429 を返す。続けて、同じ cookie で、`/token` が 200（新しいセッション）を返す状態で同じページを開く | 1 回目は 307 にならず、`location` もない。`sb-*-auth-token` を消す（maxAge 0 の）`Set-Cookie` もない。2 回目は 200 で、`Set-Cookie` に新しいアクセストークンの cookie が載る（429 が収まった後） |
| S-5 | Frontend Integration（S-4 と同じファイル） | 期限まで十分ある（90 秒より先）トークンの cookie を持って `/invite` を開く。トークンのヘッダーは非対称の `alg`（例: ES256）と `kid` を持つ。`/auth/v1/.well-known/jwks.json` は 429 を返す | 307 にならず、cookie を消す `Set-Cookie` もない。前提の確認として、スタブが `jwks.json` への要求を受けたことを確かめる |
| S-6 | Frontend Integration（S-4 と同じファイル） | S-4 と同じ cookie で `/invite` を開く。`/auth/v1/token` は 400（`refresh_token_not_found`）を返す | 307 で `/login` へリダイレクトされ、`sb-*-auth-token` が maxAge 0 で消される（本当の拒否はこれまでどおり） |
| S-7 | Frontend Integration（新しいファイル。例: `supabaseClient.ratelimit.test.ts`。`@supabase/ssr` は実物を使い、`document.cookie` に期限切れのセッションを入れる） | `refreshAccessToken()` を呼ぶ。`/auth/v1/token` は 429 を返す。続けて、時計を 60 秒より先に進め、`/token` が 200 を返す状態でもう一度呼ぶ | 1 回目は `{ kind: "offline" }` になり、`document.cookie` にセッションの cookie が残る。2 回目は `{ kind: "refreshed", token: <新しいトークン> }` になる |

- E2E 判定は No。実際の Supabase に、狙ったときに 429 を返させることはできない。auth-js から見た挙動は、実物の `@supabase/ssr`・auth-js にスタブの fetch を渡せば再現できる（S-2・S-4〜S-7）。ラッパーが包むのは fetch だけなので、ブラウザがなくても検証できる
- 今の `main` で落ちる（RED）テスト: S-1、S-2 (a)、S-3（ラッパーのモジュールがない、または fetch が渡っていない）。S-4 の 1 回目と S-5（今はリダイレクトして cookie を消す）。S-7（今は `denied` になり cookie が消える。2 回目も更新できない）
- 回帰の確認として今も通るテスト: S-2 (b)、S-6、S-1 (b)(c) の意味の部分（モジュールができてから実行できる）、既存の `middleware.test.ts`・`sessionOutcome.property.test.ts`・`middleware.property.test.ts`・`route.test.ts`。S-2 (b) は auth-js の素の挙動を固定するテストで、auth-js を上げて 429 の扱いが変わったら落ちて気づける
- 既存の `supabaseServerClient.test.ts` の `toHaveBeenCalledWith(url, key, { cookies })` は、2.1 で引数が変わるので直す。回帰ではない
- auth-js は `/token` の失敗が `AuthRetryableFetchError` のとき、`AUTO_REFRESH_TICK_DURATION_MS`（30 秒）に収まるまで 200・400・800 ms… の間隔で再試行する（`_refreshAccessToken` の `retryable`）。S-2 (a)・S-4・S-7 は `vi.useFakeTimers()` と `advanceTimersByTimeAsync` で時計を進める（再試行の条件は `Date.now()` を読むので、`Date` も偽にする）。偽にしないと、1 件ごとに約 25 秒待つ。S-2 (a) では `/token` の要求の数を記録し、D4 によってネットワークに出るのが 1 回だけであることを固定する（D4 がなければ 8 回ほどになる）。S-8 の期限はモジュールの変数なので、各テストの前に期限を消す関数で消す
- auth-js は失敗した更新の結果を、同じリフレッシュトークンについて `REFRESH_FAILURE_COOLDOWN_MS`（60 秒）保持し、その間は要求を送らない。ブラウザのクライアントは 1 つしかないので、S-7 の 2 回目は 60 秒より先に時計を進めてから呼ぶ。middleware は要求ごとにクライアントを作るので、この保持はない。ただし D4 の期限はモジュールに 1 つなので、S-4 の 2 回目は 30 秒より先に時計を進めてから呼ぶ
- S-4〜S-7 の注意: `middleware.test.ts` は `createServerClient` をモックしているので使えず、新しいファイルに分ける。fetch のスタブは `vi.stubGlobal("fetch", ...)` で差し替えるので、ラッパーは元の fetch を呼ぶときに `globalThis.fetch` を読む（モジュールの読み込み時に固定しない）。JWKS は auth-js のモジュール変数 `GLOBAL_JWKS` に保持されるので、各テストで `vi.resetModules()` してから読み込む。vitest の既定の環境は jsdom で、`crypto.subtle` がないと `getClaims()` は JWKS ではなく `/auth/v1/user` を呼ぶ。S-5 は前提の確認でこれに気づけるようにし、必要ならファイルの先頭で `// @vitest-environment node` を指定する
- テストは応答の状態・`location`・`Set-Cookie`・`RefreshResult`・ストレージと `document.cookie` の中身・warn の内容だけを見る。auth-js の内部の変数は見ない
- TLA+ のモデルの側（`tools/auth-session/`。設定 `Current` が pass、`Incident393` が `NoWrongLogout` で fail）は vitest ではなく `tools/tla/check.sh tools/auth-session` で検査する（tasks.md 3.1〜3.2、CI の Formal）
