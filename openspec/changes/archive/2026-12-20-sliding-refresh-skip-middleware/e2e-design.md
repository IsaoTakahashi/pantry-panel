# ユーザーシナリオとテスト設計: sliding-refresh-skip-middleware

## 前提（全シナリオ共通）

- 形式とスコープの選び方は、#350 で削除される前の `.claude/rules/testing.md`（`git show a88f50a^:.claude/rules/testing.md`）に従う。E2E を選ぶときの判断ツリーも同じものを使う。過去の判断は `specs/testing-decision-log.md` にある
- E2E の環境は `mock` project（localhost:3000 の dev server、ローカルの Go API、E2E 用 Supabase）。今回使う外部 API は Supabase Auth と Go API だけで、Google CSE と Supabase Realtime は使わない。判断ツリーの Q2 は No なので E2E Mock にする。`preview` project は `service-worker.spec.ts` 以外の全 spec を流すので、新しい E2E は e2e-preview でも Vercel 上で動く。D1（matcher）と D2（redirects）が Vercel のルーティング層で効いているかは、そこで追加のコストなしに確かめられる
- CI の e2e.yml は、dev server の `NEXT_PUBLIC_SUPABASE_URL` と global-setup の `E2E_SUPABASE_URL` に同じ secret を渡している。そのため D2 の cookie 名（`sb-{ref}-auth-token`）は、E2E で組み立てる cookie 名と一致する。ローカルで `reuseExistingServer` により `.env.local` の別プロジェクトで動く dev server を使い回すと一致しないので、注意する
- Unit で言えるのはモック境界の内側までである。「middleware が動かない」は `unstable_doesMiddlewareMatch` の判定まで、「redirects が効く」は `unstable_getResponseFromNextConfig` の判定までしか言えない。後者は middleware とファイルシステムのルートを考慮しない（`next-config-js/index.md`）。実際のサーバーでの挙動は E2E（S-1、S-2）で見る
- 期限の境界は、今の `getInitialStockItems` と同じく `exp <= 現在時刻` を期限切れとする（stock-items-single-fetch のレビューで決定、2026-10-18）。D3（初期の認証状態）と D4（Go API を呼ぶか）も同じ境界にそろえる
- **`exp` が読めないトークンの扱い（D4 の解釈）**: D4 の事前判定で `exp` が読めない場合は「期限切れ」とみなさず、今までどおり Go API を呼ぶ。401 なら `/auth/clear-session` へ送る。既存の `getInitialStockItems.test.ts` の多くは `exp` の無い `"tok"` を使っており、この解釈が前提になる。design に明記されていないので、指摘事項として報告する
- **E2E のセッションの作り方**: 期限切れ・refresh token 無効・チャンク分割の状態を作る E2E は、シナリオごとに `signInWithPassword` でセッションを新しく作り、その cookie を加工した `storageState` を `browser.newContext({ storageState })` に明示的に渡す（decision-log 2026-09-10）。共有の `.auth/user.json` の refresh token は使わない。使うと、ブラウザでの更新により refresh token がローテーションされ、同じ refresh token を持つ他のテストが再利用検知でセッションを失効させられるおそれがある。同じ理由で、`signOut()`（既定の `scope: "global"`）は E2E のヘルパーで呼ばない。テストユーザーの全セッションが失効する
- **サーバー側でトークンを更新しなくなることの影響**: 変更後は `/stock-items` でサーバーがトークンを更新しない。JS 無効で初期 HTML を見るテストは、`storageState` のアクセストークンが期限内であることに依存する。global-setup のトークンは実行開始時に発行され、CI の e2e は 3 分前後で終わる（2026-12-19 の実績）ので問題にはならない。ただし、E2E 用 Supabase プロジェクトの有効期限が、実行時間に比べて極端に短くないことを実装時に一度確かめる。有効期限の半分を超えて走ると、共有 `storageState` を持つ各コンテキストでスライディング更新が走り、上記の再利用検知に当たる
- Next.js の `redirect()` をモックするときは、例外を投げるモックにする（既存の `getInitialStockItems.test.ts` と同じ）

## E2E で状態を作る方法

`ssr-stock-items.spec.ts` の `buildForgedStorageState` を、セッションを加工する関数とチャンクの大きさを受け取る共通ヘルパー（例: `e2e/fixtures/sessionStorageState.ts`）に切り出す。どれも mock 環境だけで作れる。

| 状態 | 作り方 | 使うシナリオ |
|------|--------|-------------|
| cookie なし | `storageState: { cookies: [], origins: [] }`（既存の `auth.spec.ts` S-4 と同じ） | S-2 |
| チャンク分割された cookie だけ | 実際のセッションを加工せず、`createChunks(cookieKey, value, 1000)` の第 3 引数に小さい値を渡し、`.0`・`.1`… に分ける。セッションの大きさに関係なく分割される。分割しない `sb-{ref}-auth-token` は入れない | S-3 |
| アクセストークンが期限切れ、refresh token は有効 | JWT の payload の `exp` を過去（例: 現在 − 60 秒）に書き換え、セッションの `expires_at` も同じ値にする。refresh token は実物のまま。署名は payload を書き換えたので無効になるが、問題はない。SSR は期限切れなら Go API に送らず（D4）、ブラウザの supabase-js は `expires_at` を見て先に更新するので、古いトークンはどこにも送られない。片方だけでは期限切れの回を再現できないので、両方を書き換える。`expires_at` だけを過去にすると、JWT は本物のままなので、SSR は期限内とみなして Go API から在庫を取得し、初期 HTML に在庫が入ってしまう（S-6 の (1) が成り立たない）。JWT の `exp` だけを過去にすると、ブラウザは `expires_at` を見て更新を省き、署名の無効なトークンをそのまま Go API に送って 401 を受ける。ブラウザの cookie 自体の `expires` は未来のままにする | S-6 |
| 期限切れ、refresh token も無効 | 上の状態から、`refresh_token` を乱数の文字列に置き換える。Supabase は 400（Refresh Token Not Found）を返す。失効済みの本物の refresh token を作るには `signOut()` が要るが、前提に書いた理由で使わない | S-7 |
| 期限切れ、更新が一時障害で失敗 | 期限切れの状態に加えて、`page.route("**/auth/v1/token**", (r) => r.abort())` で更新の通信を落とす。supabase-js は retryable なエラーとして最大約 25 秒、間隔を空けて再試行する（`_refreshAccessToken`） | S-8 |
| 期限内、署名が不正 | 既存の `buildForgedStorageState`（署名部だけを乱数に置き換える） | S-9 |

アクセストークンを期限内のまま、発行から有効期限の半分以上たった状態は、偽造では作れない。payload を書き換えると署名が無効になり、SSR が Go API から 401 を受けて `/auth/clear-session` へ送るからである。作るにはブラウザの時計をずらす（S-11 の選択肢 B）。

## フロントエンドシナリオ

### サマリ
| # | シナリオ | 環境 | スコープ |
|---|---------|------|---------|
| S-1 | `/stock-items` では middleware が動かない。子パスや別のパスでは動く | Mock | Unit / E2E |
| S-2 | セッション cookie なしで `/stock-items` を開くと、JS を待たずに `/login` へ送られる | Mock | Unit / E2E（既存を更新） |
| S-3 | チャンク分割された cookie だけを持つログイン済みユーザーは `/login` へ送られず、在庫が初期 HTML に入る | Mock | Unit / E2E |
| S-4 | 期限内の cookie なら、middleware を通らなくても認証済みの初期状態になり、在庫が初期 HTML に入る | Mock | Unit / E2E（既存） |
| S-5 | 期限切れ・読めない cookie、偽装したヘッダーでは、未認証の初期状態になる | - | Unit |
| S-6 | 期限切れのトークンでは SSR が Go API を呼ばず、クライアントが更新して在庫を表示する | Mock | Unit / E2E |
| S-7 | 期限切れで refresh token も無効なら、ログインへの導線が出て、リダイレクトを繰り返さない | Mock | Unit（既存）/ E2E |
| S-8 | 期限切れで更新が一時障害で失敗しても、`/login` へ送られず cookie も消えない。再読み込みで回復する | Mock | Unit / E2E |
| S-9 | 期限内のトークンで Go API が 401・503 を返したときの扱いは今のまま | Mock | Unit（書き換え）/ E2E（既存） |
| S-10 | 発行から有効期限の半分以上たったかを判定する | - | Unit |
| S-11 | 起動時と画面に戻ったときに、必要なら描画を妨げずに裏で更新する | - | Unit |
| S-12 | ほかの保護ルート（`/`・`/invite`・`/no-group`）の middleware は今のまま。更新後の cookie が layout に届く | - | Unit |
| S-13 | `/login`・`/join` などで初期の認証状態が `true` になっても、表示は変わらない | Mock | 確認のみ / E2E（既存） |
| S-14 | 期限切れで在庫を取得しなかったことが、取得の所要時間と区別してログに残る | - | Unit |

---

### S-1: `/stock-items` では middleware が動かない。子パスや別のパスでは動く
**対応する spec:** ssr-session-auth「middleware は全リクエストでセッションをリフレッシュする」/ Scenario「/stock-items では期限内のトークンはネットワーク通信なしで通過する」

**Given:** middleware の `config.matcher`
**When:**  `/stock-items`、`/stock-items?x=1`、`/stock-items/abc`、`/stock-itemsx`、`/`、`/invite`、`/no-group`、`/login`、`/_next/static/a.js`、`/favicon.ico`、`/api/health` へのリクエストが来る
**Then:**  `/stock-items` と `/stock-items?x=1` では middleware は動かない。`/stock-items/abc`、`/stock-itemsx`、`/`、`/invite`、`/no-group`、`/login` では動く。静的アセットと `/api/` では今までどおり動かない

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Frontend Unit（新規 `middleware.matcher.test.ts`、または `middleware.test.ts` に describe を追加） | `unstable_doesMiddlewareMatch({ config, url })` に `middleware.ts` の実物の `config` を渡し、上の各 URL で一致する・しないを確認する | tasks 2.1。`stock-items$` を `stock-items` と書き間違えると `/stock-itemsx` と `/stock-items/abc` が外れるので、そこが discriminator になる |
| E2E Mock（新規。`ssr-stock-items.spec.ts` に追加してよい） | 認証済みのコンテキストで `request.get("/stock-items")` の応答の `Server-Timing` に `claims` が含まれないこと。対照として `request.get("/invite", { maxRedirects: 0 })` には `claims` が含まれること | 対照も `maxRedirects: 0` で送る。万一コンテキストが未認証だと、リダイレクトを追った先の `/login` では middleware が早く return して `Server-Timing` を付けないので、対照が別の理由で落ちる。リダイレクトの 307 自体には `claims` が付く。 対照が無いと、dev server が middleware の `Server-Timing` を返さない場合にも通ってしまう。preview で Vercel が `Server-Timing` を書き換えて不安定になる場合は、このテストだけ `PREVIEW_URL` があるときに skip する |

**E2E判定:** Yes（E2E Mock）
**理由:** 判断ツリーの Q1 は Yes。matcher の正規表現は Next がビルド時に解析して変換する（`_next/data` 用の変形などが加わる）。Unit のヘルパーは同じ変換を通るが、実際に動くサーバーで middleware が呼ばれていないことを外から観測できるのは、`Server-Timing` の `claims` が無いことだけである。`request` を使うだけなので安い。Q2 は No なので Mock

---

### S-2: セッション cookie なしで `/stock-items` を開くと、JS を待たずに `/login` へ送られる
**対応する spec:** ssr-session-auth「middleware は未ログイン時に保護ルートから /login へリダイレクトする」/ Scenario「未ログインで保護ルートにアクセスするとリダイレクトされる」

**Given:** セッション cookie を持たない
**When:**  `/stock-items` を開く
**Then:**  ルーティングのリダイレクト規則で `/login` へ 307 で送られる。middleware は動かない

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Frontend Unit（新規。例: `next.config.test.ts`） | `unstable_getResponseFromNextConfig` で次を確認する。(a) cookie なし → 307、`getRedirectUrl` が `/login`。(b) `sb-{ref}-auth-token` あり → 200（規則が一致しない）。(c) `sb-{ref}-auth-token.0` だけ → 200。(d) 別プロジェクトの `sb-other-auth-token` だけ → 307。(e) `activeGroupId` cookie だけ → 307。(f) `NEXT_PUBLIC_SUPABASE_URL` 未設定 → 規則が無く 200。(g) `/stock-items/abc`・`/login` は cookie なしでも 200（規則は `/stock-items` だけ） | tasks 3.1。`{ref}` の組み立て（ホスト名の先頭のラベル）を誤ると (b)(c) が 307 になる。`next.config.ts` は本番では `withSerwist` で包まれるので、規則を返す関数を切り出して `nextConfig: { redirects }` に渡す形にするとテストしやすい。できれば実物の `next.config.ts` を読み込んで (a)(b) を確かめるケースも 1 つ置き、組み込み忘れを防ぐ |
| E2E Mock（既存 `auth.spec.ts` S-4・S-4回帰を更新） | 今のテストはそのまま通る（JS 無効でも有効でも `/login` に着く）。テスト名の「middleware が」を「サーバー側で」などに直す。加えて、空の `storageState` のコンテキストで `request.get("/stock-items", { maxRedirects: 0 })` が 307、`location` が `/login`、`Server-Timing` に `claims` が無いことを確認する | 最後の確認で、middleware ではなくリダイレクト規則が送っていることが分かる |

**E2E判定:** Yes（E2E Mock、既存を更新）
**理由:** 判断ツリーの Q1 は Yes。「JS を待たずに」は JS を止めたブラウザで見ないと確かめられない。既存の S-4（JS 無効）は、変更後にリダイレクト規則を入れ忘れると red になる（`AuthGuard` の「ログインが必要です」が出るだけで URL は `/stock-items` のまま）。そのため、この change の discriminator として働く。Q2 は No なので Mock

---

### S-3: チャンク分割された cookie だけを持つログイン済みユーザーは `/login` へ送られず、在庫が初期 HTML に入る
**対応する spec:** ssr-session-auth / Scenario「チャンク分割されたセッション cookie だけを持つユーザーはリダイレクトされない」、Scenario「期限内のセッション cookie があれば認証済みの初期状態で描画される」（複数の chunk の場合）

**Given:** 期限内で署名も正しいセッションを、`sb-{ref}-auth-token.0`・`.1`… に分けた cookie だけで持つ。分割しない `sb-{ref}-auth-token` は持たない。activeGroupId cookie があり、在庫を 1 件 seed してある
**When:**  JS を無効にしたブラウザで `/stock-items` を開く
**Then:**  `/login` へは送られず、初期 HTML の `article[aria-label=<商品名>]` が表示される

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| E2E Mock（`ssr-stock-items.spec.ts` に追加） | `createChunks(cookieKey, value, 1000)` で強制的に分けた cookie の `storageState` を渡し、`javaScriptEnabled: false` で開く。URL が `/stock-items` のまま、seed した商品の article が見える。コンテキストの cookie に分割しない名前が無いことも確かめる（前提の確認） | 「E2E で状態を作る方法」を参照。この 1 本で、リダイレクト規則の `missing` と、`getServerAuthBootstrap()` がチャンクを読めることの両方を通しで見る |
| Frontend Unit | S-2 の (c) と、S-4 の bootstrap のチャンクのケース | — |

global-setup の `.auth/user.json` が分割されているかどうかは、セッションの大きさで決まる。実装時に一度確認し、分割されていなければ、既存の S-4（ssr-stock-items の JS 無効テスト）が分割なしの形を通しで担保していると記録する。分割されていれば、分割なしの形は Unit だけで担保することになる。ブラウザの cookie は 1 個 4KB 程度が上限なので、分割なしの形を E2E で強制的に作れるのは値が小さいときに限られる。

**E2E判定:** Yes（E2E Mock）
**理由:** 判断ツリーの Q1 は Yes。design の Risks にある「cookie 名の組み立てを誤ると、ログイン済みのユーザーが `/login` へ飛ばされる」は、実際の環境変数から作った規則と、`@supabase/ssr` が実際に作る cookie 名との組み合わせで起きる。Unit ではテストが自分で書いた cookie 名どうしを比べることになり、両方を同じように間違えても通ってしまう。Q2 は No なので Mock

---

### S-4: 期限内の cookie なら、middleware を通らなくても認証済みの初期状態になり、在庫が初期 HTML に入る
**対応する spec:** ssr-session-auth「Server Component はセッション cookie から初期の認証状態を決める」/ Scenario「期限内のセッション cookie があれば認証済みの初期状態で描画される」、stock-items-ssr-prefetch / Scenario「JavaScript無効でも商品一覧が見える」

**Given:** 期限内のアクセストークンを含むセッション cookie と activeGroupId cookie を持ち、在庫を 1 件 seed してある
**When:**  JS を無効にしたブラウザで `/stock-items` を開く
**Then:**  `getServerAuthBootstrap()` が cookie から `initialAuthenticated: true` を返し、`AuthGuard` がゲートを開き、初期 HTML に在庫が描画される

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Frontend Unit（`serverAuthBootstrap.test.ts` を書き換え） | `next/headers` の `cookies()` をモックし、`buildSessionCookies` で作った cookie で確認する。期限内（`exp` が現在 + 3600）の分割なし → `true`。同じトークンを複数の chunk に分けたもの → `true`。`initialGroupId` は今までどおり activeGroupId cookie から読む | tasks 4.1。`NEXT_PUBLIC_SUPABASE_URL` を設定する。トークンは `h.<payload>.s` 形式で `exp` を入れる（既存の `jwtWithPayload` と同じ） |
| Frontend Unit（新規。JWT を読む共有関数のテスト、例: `src/lib/jwtClaims.test.ts`） | `exp` と `iat` を数値で返す。`exp` が無い、数値でない、payload が base64url として壊れている、`.` が足りない場合は読めない扱い（`null` など）になる。例外は投げない | tasks 1.2。今の `readJwtExp` のケースを移す |
| E2E Mock（既存 `ssr-stock-items.spec.ts`「cookie設定済み・有効なgroupIdのとき、JS実行前の初期HTMLに商品名が含まれる」） | 変更せずにそのまま通る。コメントの「middleware→layout→…」の連鎖の説明は、middleware を通らない形に直す（tasks 7.2） | 変更後に `getServerAuthBootstrap()` がまだヘッダーを読んでいると、`initialAuthenticated` が `false` になり、`AuthGuard` は何も描画しないので red になる。D3 の discriminator として働く。cookie 名の組み立てを誤ったときも、`/login` へ送られて red になるので、design の Risks にある「ループにならないか」の確認も兼ねる |

**E2E判定:** Yes（E2E Mock、既存）
**理由:** 判断ツリーの Q1 は Yes。初期 HTML に在庫が入ることは、JS を止めたブラウザで見ないと確かめられない。新しい spec は作らない

---

### S-5: 期限切れ・読めない cookie、偽装したヘッダーでは、未認証の初期状態になる
**対応する spec:** ssr-session-auth / Scenario「期限切れ・読めない cookie では未認証の初期状態になる」、Scenario「偽装したヘッダーは初期状態に影響しない」

**Given:** 次のいずれかのリクエスト
- (a) アクセストークンの `exp` が過去
- (b) `exp` が現在時刻ちょうど
- (c) cookie の値が壊れていて読めない（JSON として読めない、`base64-` の中身が壊れている）
- (d) アクセストークンの payload が読めない、または `exp` が無い
- (e) セッション cookie が無い
- (f) 別プロジェクトの `sb-other-auth-token` だけがある
- (g) `NEXT_PUBLIC_SUPABASE_URL` が未設定
- (h) セッション cookie が無く（または期限切れで）、`x-pp-authenticated: 1` ヘッダーがある

**When:**  `getServerAuthBootstrap()` が呼ばれる
**Then:**  すべて `initialAuthenticated: false` になり、例外は投げない

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Frontend Unit（`serverAuthBootstrap.test.ts`） | (a)〜(h) をそれぞれ 1 ケースで確認する。(b) は `vi.useFakeTimers` で時刻を固定する。(h) は `headers()` のモックが `x-pp-authenticated` に `"1"` を返す状態で、`false` になることを確かめる | (h) は spec の「リクエストヘッダーを判定に使ってはならない」の discriminator。ヘッダーを読む実装が残ると red になる。tasks 4.1 |

**E2E判定:** No
**理由:** 判断ツリーの Q1 は No。入力は cookie とヘッダー、出力は真偽値だけで、ブラウザは要らない。未認証の初期状態で描画されたあとの画面の動きは、S-6〜S-8 の E2E が見る

---

### S-6: 期限切れのトークンでは SSR が Go API を呼ばず、クライアントが更新して在庫を表示する
**対応する spec:** ssr-session-auth「/stock-items ではトークンの署名検証を Go API に委ねる」/ Scenario「期限切れのトークンでは SSR が Go API を呼ばず、クライアントが更新して表示する」

**Given:** アクセストークンは期限切れで、refresh token は有効。activeGroupId cookie があり、在庫を 1 件 seed してある
**When:**  JS が有効なブラウザで `/stock-items` を開く
**Then:**  SSR は Go API を呼ばずに、在庫なしで描画する。`/login` へは送られない。ブラウザの supabase-js がトークンを更新し、在庫を取得して表示する

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Frontend Unit（`getInitialStockItems.test.ts` に追加） | `exp` が過去のトークンと、`exp` が現在時刻ちょうどのトークンで、`fetchStockItems` が呼ばれず、`null` を返し、`redirect` が呼ばれない | tasks 5.1。D4 の discriminator。E2E では、SSR が Go API を呼んでも 401 → 期限切れなので `null` という同じ結果になり、区別できない |
| Frontend Unit（`getInitialStockItems.test.ts`） | `exp` が読めないトークン（`"tok"`）では、今までどおり `fetchStockItems` を呼ぶ | 前提の「`exp` が読めないトークンの扱い」を固定する。既存の「cookieとauth-tokenが揃っているとき fetchStockItems の結果を返す」がそのまま担保する |
| E2E Mock（`ssr-stock-items.spec.ts` に追加） | 「E2E で状態を作る方法」の期限切れの `storageState` を渡す。(1) `context.request.get("/stock-items", { maxRedirects: 0 })` が 200 で、本文に seed した商品名が無い。(2) `page.on("request")` で、ブラウザから `**/auth/v1/token?grant_type=refresh_token` への POST が出たことを記録する。(3) `page.goto("/stock-items")` のあと、商品の article が見えて、URL が `/login` でない。(4) 最初の document 応答に `sb-*-auth-token` の Set-Cookie が無い。(5) 更新後の cookie のアクセストークンの `exp` が未来になっている | (2)(4) が、この change の discriminator になる。変更前は middleware がサーバー側で更新していたので、document 応答に Set-Cookie が載り、ブラウザからの更新は出なかった |

**E2E判定:** Yes（E2E Mock）
**理由:** 判断ツリーの Q1 は Yes。期限切れの回の流れは、SSR（在庫なし）→ 未認証の初期状態 → ブラウザの supabase-js が cookie を読んで更新 → `onAuthStateChange` → グループと在庫の取得、という連鎖でできている。各部品の Unit はモックでつながるので、実際の supabase-js が cookie のセッションを読んで更新し、更新後の cookie を書き戻すところは E2E でしか観測できない。Q2 は No なので Mock

---

### S-7: 期限切れで refresh token も無効なら、ログインへの導線が出て、リダイレクトを繰り返さない
**対応する spec:** ssr-session-auth / Scenario「refresh token が無効なときはログインへの導線が出て、リダイレクトを繰り返さない」

**Given:** アクセストークンは期限切れで、refresh token は無効（乱数の文字列）
**When:**  JS が有効なブラウザで `/stock-items` を開く
**Then:**  ブラウザでの更新が 400 で失敗する。supabase-js がセッションを消し、`AuthGuard` が「ログインが必要です」と「ログイン画面へ」のリンクを出す。保護ルートと `/login` の間でリダイレクトを繰り返さない。再読み込みすると、cookie が無いのでリダイレクト規則で `/login` へ送られ、そこに留まる

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| E2E Mock（`ssr-stock-items.spec.ts` に追加、または新規 spec） | (1) `page.goto("/stock-items")` のあと「ログインが必要です」が見える。(2) 2 秒待っても URL が変わらない。(3) `context.cookies()` に `sb-*-auth-token` が残っていない。(4) `page.reload()` で URL が `/login` になり、2 秒後も `/login` のまま。(5) どの document 応答にも seed した商品名が無い | 変更前は middleware が `getSession()` の確定的なエラーで cookie を消し、最初の応答で `/login` へ送っていた。変更後は着地点が「`/stock-items` で導線を表示」に変わる。spec はどちらも満たすが、テストは変更後の着地点で書く |
| Frontend Unit（既存 `AuthGuard.test.tsx`） | `loading` が `false` で `session` が `null` のとき、フォールバックの UI が出る | 変更なし。auth-guard spec の「受動的なセッション喪失時にフォールバックUIを表示する」 |

**E2E判定:** Yes（E2E Mock）
**理由:** 判断ツリーの Q1 は Yes。ループが起きないことは、ブラウザの cookie ストア、supabase-js のセッション削除、リダイレクト規則、`/login` のクライアントの判定がつながった結果として決まる。Unit では各部品しか見られない。Q2 は No なので Mock

---

### S-8: 期限切れで更新が一時障害で失敗しても、`/login` へ送られず cookie も消えない。再読み込みで回復する
**対応する spec:** ssr-session-auth / Scenario「一時的な障害で期限切れのまま通過した場合はログアウトさせない」

**Given:** アクセストークンは期限切れで、refresh token は有効。ブラウザから Supabase Auth の `/token` への通信が落ちる
**When:**  JS が有効なブラウザで `/stock-items` を開き、そのあと通信が戻ってから再読み込みする
**Then:**  `/login` へは送られず、セッション cookie も消えない。再読み込みすると更新が成功し、在庫が表示される

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| E2E Mock（新規、または `ssr-stock-items.spec.ts` に追加） | (1) `page.route("**/auth/v1/token**", (r) => r.abort())` を設定して `page.goto("/stock-items")`。(2) 3 秒後に、URL が `/stock-items` のままで、`context.cookies()` に `sb-*-auth-token` が残っている。(3) `page.unroute(...)` して `page.reload()` すると、商品の article が見える | supabase-js は retryable なエラーを最大約 25 秒再試行し、その間 `getSession()` は解決しない。検証は再試行の完了を待たずに 3 秒時点で行い、テストの所要時間を抑える。同じ refresh token の失敗は supabase-js のクライアント単位で 60 秒キャッシュされるので、回復はページ内ではなく再読み込みで確かめる |
| Frontend Unit（`AuthContext.test.tsx` に追加、回帰の確認） | `getSession()` が `{ session: null, error: AuthRetryableFetchError }` で解決したとき、`router.push` / `router.replace` で `/login` へ遷移しない | 今の AuthContext もエラーで遷移しないので、変更の前後どちらでも green になる。discriminator ではなく、スライディング更新を足すときに遷移を混ぜないための回帰の確認 |

画面には、再試行が終わったあと `AuthGuard` の「ログインが必要です」が出る。cookie は残っており、実際にはログアウトしていない。この表示は今と同じだが、spec の「ログアウトさせない」とは文言が合わない。指摘事項として報告する。

**E2E判定:** Yes（E2E Mock）
**理由:** 判断ツリーの Q1 は Yes。変更前は middleware の fail open がこの状況を担っており、Unit で見ていた。変更後はブラウザの supabase-js と cookie ストアの挙動になり、`page.route` で再現できるようになった。cookie が残ることは supabase-js の実装に依存するので、実物で確かめる。Q2 は No なので Mock

---

### S-9: 期限内のトークンで Go API が 401・503 を返したときの扱いは今のまま
**対応する spec:** ssr-session-auth / Scenario「署名が不正なトークンでは在庫が返らず /login へ送られる」、Scenario「Go API が鍵を解決できないときはログアウトさせない」

**Given:** 期限内のアクセストークンを持つ
**When:**  SSR で Go API が 401 または 503 を返す。または、取得の途中で期限が切れて 401 が返る
**Then:**  期限内の 401 → `/auth/clear-session` へ redirect。503 → `null`。取得の途中で期限が切れた 401 → `null`（redirect しない）

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Frontend Unit（`getInitialStockItems.test.ts` を書き換え） | 「401 で exp が過去のとき、null を返し redirect しない」と「401 で exp が現在時刻ちょうどのとき、期限切れ側として null を返す」を、読み取り時は期限内のトークンにし、`fetchStockItems` のモックの中で `vi.setSystemTime` で時刻を `exp` 以降へ進めてから `HttpError(401)` を投げる形にする。`null` が返り、`redirect` が呼ばれず、「401 with expired token」のログが出る | 今の形のままだと、D4 の事前判定で Go API を呼ばずに `null` を返すので、401 の分岐を通らずに green になる。tasks 5.1 の「取得中に期限が切れた場合の 401 → `null`」 |
| Frontend Unit（既存） | 「401 でトークンの exp が未来のとき、/auth/clear-session へ redirect し、null を resolve しない」「401 で exp が読み取れないトークン(payload 壊れ)のとき、redirect する」「401 で exp が無いトークンのとき、redirect する」、503 を含む「401 以外の失敗は null」 | 変更なしで通る。後ろの 2 つは、前提の「`exp` が読めないトークンは Go API を呼ぶ」に依存する |
| E2E Mock（既存 `ssr-stock-items.spec.ts`「S-5: 期限内だが署名が不正なトークンでは…」） | 変更せずに通る。`buildForgedStorageState` のコメントにある「middleware の getSession() は期限内として通し」は、middleware を通らない形に直す | 共通ヘルパーへの切り出しに合わせて書き換える |

**E2E判定:** Yes（E2E Mock、既存）
**理由:** 既存のテストをそのまま回帰として使う。新しい E2E は追加しない

---

### S-10: 発行から有効期限の半分以上たったかを判定する
**対応する spec:** ssr-session-auth「クライアントはアクセストークンを期限前に更新する」/ Scenario「発行から有効期限の半分以上たったトークンは裏で更新される」「発行から間もないトークンは更新されない」

**Given:** `iat` と `exp` を持つ（または持たない）アクセストークンと、現在時刻
**When:**  判定関数を呼ぶ
**Then:**  `now - iat >= (exp - iat) / 2` なら「更新が必要」。`iat` か `exp` が読めなければ「不要」

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Frontend Unit（新規。判定関数のテスト） | 現在時刻を引数で渡し、次を確認する。半分の 1 秒前 → 不要。ちょうど半分 → 必要。半分を過ぎた → 必要。期限切れ（`now >= exp`）→ 必要と判定するが、呼び出し側で二重に更新しないことは S-11 で見る。`iat` が無い・`exp` が無い・トークンが壊れている → 不要。有効期限が 3600 秒でも 172800 秒でも同じ式で判定される（しきい値がトークン自身から決まる） | tasks 6.1。秒とミリ秒の取り違えは、`Date.now()` をそのまま渡すと全部「不要」になるケースで検出できるよう、引数の単位を型か名前で明示する |

**E2E判定:** No
**理由:** 判断ツリーの Q1 は No。純粋関数で、入出力だけで確かめられる

---

### S-11: 起動時と画面に戻ったときに、必要なら描画を妨げずに裏で更新する
**対応する spec:** ssr-session-auth「クライアントはアクセストークンを期限前に更新する」/ Scenario「発行から有効期限の半分以上たったトークンは裏で更新される」「発行から間もないトークンは更新されない」「更新に失敗しても表示は続く」

**Given:** `AuthProvider` を描画し、モックの Supabase クライアントの `getSession()` が、`iat`・`exp` を持つアクセストークンのセッションを返す
**When:**  最初の `getSession()` が解決する。または `document.visibilityState` が `visible` になり `visibilitychange` が発火する
**Then:**  更新が必要なら、idle のあとに `refreshSession()` が 1 回だけ呼ばれる。描画は更新を待たない。失敗してもセッションは消えない

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Frontend Unit（`AuthContext.test.tsx` に describe を追加） | モックの `auth` に `refreshSession` を足す。次を 1 ケースずつ確認する。(a) 半分を過ぎたトークン → idle（`requestIdleCallback` のスタブ、または jsdom で無い場合の `setTimeout` を fake timers で進める）のあとに `refreshSession` が 1 回呼ばれる。idle の前には呼ばれない。(b) 発行直後のトークン → 呼ばれない。(c) `visibilitychange` で `visible` に戻ったとき、その時点で半分を過ぎていれば呼ばれる（fake timers で時刻を進める）。`hidden` になったときは呼ばれない。(d) 実行中に `visibilitychange` が重なっても、2 回目は呼ばれない。(e) `refreshSession` が解決しない状態でも、認証済みの子要素が描画される（更新が描画を待たせない）。(f) `refreshSession` がエラーで解決、または reject しても、`session` は残り、未処理の rejection も出ない。(g) `getSession()` が期限切れのセッションを内部で更新して発行直後のトークンを返した場合、`refreshSession` は呼ばれない。(h) StrictMode の二重マウントでも、起動時の呼び出しは 1 回。(i) unmount 後は `visibilitychange` で呼ばれない（リスナーが外れる） | tasks 6.3。既存のテストは `"tok"` のような `exp` の無いトークンを使っているので、更新は走らず影響を受けない。新しいケースでは `iat`・`exp` を入れたトークンを作る |
| Frontend Unit（`AuthContext.test.tsx`） | 更新が成功して `onAuthStateChange` に `TOKEN_REFRESHED` と新しいトークンが届くと、セッションが差し替わる | 既存の「onAuthStateChange でセッション更新時にグループを再取得する」が担保する。変更なし |

E2E を足すかどうかは、次の 2 案から選ぶ。

- **選択肢 A（推奨）: Unit だけにし、効果は本番の計測で確かめる。** スライディング更新が黙って働かなくなっても、壊れるのは速さだけで、期限切れの経路（S-6）に戻るだけである。その経路は S-6 の E2E が守っている。効果は tasks 8.4 の Supabase edge ログ（refresh の呼び出し元が `Vercel Edge Functions` からブラウザに置き換わること）で確かめる
- **選択肢 B: ブラウザの時計をずらした E2E Mock を 1 本足す。** 新しくサインインしたセッションのトークンから `iat + (exp - iat) * 0.6` を計算し、`page.clock.install({ time })` でブラウザの時計をそこへ進めてから `/stock-items` を開く。サーバーと Supabase は実際の時刻で動くので、SSR は期限内として在庫を返し、ブラウザだけが「半分を過ぎた」と判定する。ブラウザから `/auth/v1/token?grant_type=refresh_token` が出ること、更新後の cookie のアクセストークンが変わることを確かめる。対照として、時計をずらさない場合は 5 秒待っても出ないことを確かめる。`page.clock` が `requestIdleCallback` も差し替えるので、時計が進む設定になっているかを実装時に確認する必要がある

推奨は A。B は「新しいトークンがセッション cookie に保存される」を実物で確かめられるが、その部分は supabase-js の `refreshSession()` の責務で、S-6 の E2E が同じ保存の経路（更新後の cookie の書き戻し）を通っている。B を足しても、守れるものに比べてテストの複雑さが大きい。

**E2E判定:** No（選択肢 A の場合）
**理由:** 判断ツリーの Q1 は No。契機・遅延・重複防止・失敗時の扱いは、モックのクライアントと fake timers で直接確かめられる

---

### S-12: ほかの保護ルート（`/`・`/invite`・`/no-group`）の middleware は今のまま。更新後の cookie が layout に届く
**対応する spec:** ssr-session-auth「middleware は全リクエストでセッションをリフレッシュする」/ Scenario「有効なセッションはリフレッシュされる」「リフレッシュ失敗時もリクエストを継続する」「確定的に無効なトークンは fail open の対象外」、「middleware は未ログイン時に保護ルートから /login へリダイレクトする」/ Scenario「確定的に無効なトークンによる redirect 時、セッション cookie が失効させられる」

**Given:** `/`・`/invite`・`/no-group` へのリクエスト
**When:**  `getClaims()` が、認証済み、未ログイン、retryable なエラー、確定的なエラー、例外のいずれかを返す。または `getClaims()` の中でトークンが更新される
**Then:**  今までと同じ分岐（通過、fail open、cookie を消して `/login`）になる。トークンが更新された場合、更新後の cookie はブラウザへの Set-Cookie と、後続の Server Component へ転送されるリクエストの cookie の両方に載る

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Frontend Unit（`middleware.test.ts`） | 既存の `getClaims` 系のテスト（`/invite` などに送っているもの）は、そのまま green。「S-7: セッションリフレッシュ成功時、更新後の cookie が Set-Cookie として付与される」に、`res.headers.get("x-middleware-override-headers")` に `cookie` が含まれ、`res.headers.get("x-middleware-request-cookie")` に更新後の値が含まれる、という assert を足す | 今この assert があるのは、削除する `/stock-items` の S-2 のテストだけである。D3 は、ほかの保護ルートで middleware が更新した cookie を layout の `cookies()` が読めることを前提にしているので、`/invite` の側に移す（decision-log 2026-10-19）。`x-pp-authenticated` のための `rebuildResponseFromRequest()` が無くなっても、`setAll` 内の `NextResponse.next({ request })` で転送されることをこの assert で守る |

**E2E判定:** No
**理由:** 判断ツリーの Q1 は No。変えない経路の回帰で、既存の Unit で足りる。既存の `auth.spec.ts` S-5（`/no-group`）と S-6（`/invite`）も回帰としてそのまま通る

---

### S-13: `/login`・`/join` などで初期の認証状態が `true` になっても、表示は変わらない
**対応する spec:** なし（design D3 の `EXCLUDED_PATHS` の項、tasks 4.4）

**Given:** 期限内のセッション cookie を持つ
**When:**  `/login`、`/join`、`/invite`、`/no-group` を開く
**Then:**  `initialAuthenticated` が `true` になるが、表示は今と同じ

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| 確認のみ（コード） | `initialAuthenticated` を読むのが `AuthGuard` だけで、`AuthGuard` を使うのが `/stock-items`（`StockItemsClient`）だけであることを、実装時に grep で確認し、PR に書く | 2026-12-20 時点の grep では、`layout.tsx`（渡すだけ）、`AuthContext.tsx`、`AuthGuard.tsx` だけが参照している |
| E2E Mock（既存） | `auth.spec.ts` S-6（`/invite` の見出しが表示される） | 変更なし。ログイン済みで `/login` を開いたときの E2E は今も無い。`/login` は `useAuth()` の `session` だけを見て `/stock-items` へ戻すので、`initialAuthenticated` の変化の影響を受けない |

**E2E判定:** No（新規なし）
**理由:** 値を使う箇所が 1 つしかなく、使っていないページの表示が変わる経路が無い。新しいテストは、守るものが無いので足さない

---

### S-14: 期限切れで在庫を取得しなかったことが、取得の所要時間と区別してログに残る
**対応する spec:** stock-items-ssr-prefetch「区間ごとの所要時間を観測可能にする」/ Scenario「各区間の所要時間が記録される」「期限切れで取得しなかったことが記録される」

**Given:** `/stock-items` へのリクエスト
**When:**  期限内のトークンで在庫を取得する。または、期限切れのトークンで取得をやめる
**Then:**  期限内では `readAccessTokenFromCookies;dur=` と `fetchStockItems;dur=` が出る。期限切れでは `readAccessTokenFromCookies;dur=` と、取得しなかったことを表すログが出て、`fetchStockItems;dur=` は出ない

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Frontend Unit（`getInitialStockItems.test.ts`） | 既存の「観測性: readAccessTokenFromCookies/fetchStockItems の所要時間をログ出力する」はそのまま green。期限切れのケースを足し、取得しなかったことのログが 1 回出ることと、`fetchStockItems;dur=` を含むログが出ないことを確認する | S-6 の Unit と同じテストに観点として相乗りしてよい。ログの文言は実装に任せ、テストは「401 with expired token」などほかの分岐のログと区別できることを見る |

**E2E判定:** No
**理由:** 判断ツリーの Q1 は No。ログの出力はモックで直接確かめられる。本番での値は tasks 8.4 で見る

---

## 削除・書き換えが必要な既存テスト

### `frontend/src/middleware.test.ts`

削除する。

- describe「/stock-items: getSession() による判定（getClaims・在庫先読みなし）」とその中のすべて（今の L509〜832）
  - 「S-1: 期限内のセッションなら getSession だけで通過し、x-pp-authenticated: 1 を付ける（getClaims は呼ばない）」
  - 「S-1/S-4: cookie がすべて揃っていても middleware は fetchStockItems を呼ばず、x-pp-initial-items を付けない」
  - 「S-2: getSession 内でセッションが更新されたとき、新しい cookie と Cache-Control が response に載り、x-pp-authenticated も付く」（下流への転送の assert は S-12 のとおり `/invite` の S-7 に移す）
  - describe「S-3: getSession の結果の分類」の (a)〜(e) の 7 件
  - describe「S-11: Server-Timing は claims 区間（getSession の所要時間）だけで、items 区間は無い」の 3 件
- `x-pp-authenticated` のテスト 5 件（今の L391〜452）
  - 「S-10: 認証済みのとき request.headers に x-pp-authenticated: 1 がセットされる」
  - 「S-10: 未ログイン確定（data===null, error===null）のとき x-pp-authenticated を付与しない」
  - 「S-10: /login は除外ルートなので x-pp-authenticated は付与されない（getClaims自体呼ばれない）」（`getClaims` が呼ばれないことは「/login は除外ルートなので getClaims を呼ばず通過させる」が担保している）
  - 「S-10: クライアントが x-pp-authenticated を偽装して送っても、未認証判定なら除去される」
  - 「S-10: 除外ルートでもクライアントが偽装した x-pp-authenticated は除去される」
  - 偽装への対策は、`getServerAuthBootstrap()` がヘッダーを読まないこと（S-5 の (h)）に移る

書き換える。

- 「S-7: セッションリフレッシュ成功時、更新後の cookie が Set-Cookie として付与される」: 下流への転送の assert を足す（S-12）
- describe「S-9: /stock-items 以外の保護ルートは getClaims() で判定する」の `it.each`「%s では getClaims を呼び、getSession は呼ばない」: `expect(req.headers.get("x-pp-authenticated")).toBe("1")` を消す。`getSession` は middleware から呼ばれなくなるので、`getSessionMock` の assert ごと消し、テスト名も「%s では getClaims で判定する」などに直す
- 「/stock-items/<子パス> は /stock-items と同一ではないので getClaims で判定する」: 残す。`getSessionMock` の assert は消す
- ファイル先頭のコメント（`/stock-items は getSession()` の説明）と、使われなくなる `getSessionMock`、`vi.mock("@/lib/api")` と `fetchStockItems` の import、`authTokenCookies`、`buildSessionCookies` と `Session` の import を消す

### `frontend/src/lib/serverAuthBootstrap.test.ts`

- 「returns initialAuthenticated=true when x-pp-authenticated header is '1'」: 削除し、期限内の cookie で `true` になるテスト（S-4）に置き換える
- 「returns initialAuthenticated=false when header is absent」: 削除し、S-5 の (a)〜(h) に置き換える。(h) が、ヘッダーがあっても `false` になることを見る
- 「returns initialGroupId from the active-group cookie when present」「returns initialGroupId=undefined when the cookie is absent」: 残す。`mockHeadersGet.mockReturnValue("1")` は不要になるので消す

### `frontend/src/app/stock-items/getInitialStockItems.test.ts`

- 「401 で exp が過去のとき、null を返し redirect しない」「401 で exp が現在時刻ちょうどのとき、期限切れ側として null を返す」: S-9 のとおり、取得の途中で期限が切れる形に書き換える。そのままでも green になるが、401 の分岐を通らなくなる
- 追加: S-6 と S-14 の期限切れのケース

### `frontend/src/contexts/AuthContext.test.tsx`

- `mockClient.auth` に `refreshSession` を足す。既存のテストは変更しない（`exp` の無いトークンなので更新は走らない）
- 追加: S-8 と S-11 のケース

### E2E

- `frontend/e2e/auth.spec.ts`「S-4: JS無効でも middleware が /login へリダイレクトする」: テスト名を直し、S-2 の `maxRedirects: 0` の確認を足す。「S-4回帰: JS有効でも同じ結果になる」はそのまま
- `frontend/e2e/ssr-stock-items.spec.ts`: 冒頭と各テストのコメントにある「middleware→layout→…」「middleware の getSession() は期限内として通し」を直す（tasks 7.2）。`buildForgedStorageState` を共通ヘルパーに切り出す。S-1・S-3・S-6・S-7・S-8 の E2E を足す（S-7・S-8 は別の spec に分けてもよい）

## バックエンドシナリオ

Go API は変更しない（Non-Goal）。このフロントエンドの変更が依存する契約（署名が不正・期限切れのトークンは 401、鍵を解決できないときは 503、所属していないグループは 403）は、既存の `backend/middleware/auth_test.go` が担保しており、追加するテストは無い。
