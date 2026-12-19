# ssr-session-auth Specification

## Purpose
`@supabase/ssr` による cookie ベースのセッション管理を提供する。ブラウザの `localStorage` ではなく cookie にセッションを保存することで、Server Component や Route Handler などサーバー側の経路からも認証状態を判断できるようにする。`middleware.ts` が `/stock-items` を除く全リクエストでセッション cookie のリフレッシュを試み（失敗時は fail open）、未ログイン時には保護ルートから `/login` へサーバー側でリダイレクトする（`/stock-items` ではルーティングのリダイレクト規則が担い、トークンの更新はクライアントが行う）。また、OAuth サインインフローを標準の PKCE + コールバックルート方式（`/auth/callback`）に置き換え、認可コードのセッション交換をサーバー側で行い cookie に書き込む契約を定義する。

## Requirements

### Requirement: セッションは cookie ベースで管理される

認証セッションは `@supabase/ssr` により cookie に保存される SHALL。ブラウザの `localStorage` にはセッション情報を保存しない MUST。

#### Scenario: サインイン後、セッションが cookie に保存される
- **WHEN** ユーザーが Google サインインを完了する
- **THEN** セッション情報が cookie に保存され、`localStorage` にはセッション関連のキーが書き込まれない

### Requirement: middleware は全リクエストでセッションをリフレッシュする

`middleware.ts` は全ページリクエストに対してセッション cookie のリフレッシュを試みる SHALL。**セッション状態を確定できない場合**（ネットワーク障害等の retryable なエラー、または並行する `signOut` によりリフレッシュ結果が破棄された場合）は、リクエストの処理を継続する MUST（fail open）。一方、**トークンが確定的に無効と判定された場合**（署名検証失敗、refresh token の無効等）は、fail open の対象としない MUST NOT——未ログイン扱いとして扱い、保護ルートであれば通常の未ログインリダイレクト（次の Requirement）に従う。

ただし `/stock-items` では、middleware はトークンの署名を検証しない SHALL（Requirement「`/stock-items` ではトークンの署名検証を Go API に委ねる」を参照）。`/stock-items` で middleware が確定的に無効と判定するのは、セッション cookie が無い場合と、期限切れトークンの更新が確定的なエラー（refresh token の無効等）で失敗した場合に限られる。

#### Scenario: 有効なセッションはリフレッシュされる
- **WHEN** 有効なセッション cookie を持つユーザーがページに遷移する
- **THEN** セッション cookie が最新の状態にリフレッシュされる

#### Scenario: リフレッシュ失敗時もリクエストを継続する（fail open は retryable なエラー・discard 系のレースに限る）
- **WHEN** セッションリフレッシュ処理が一時的な障害（ネットワーク断・Supabase 側の retryable なエラー等）で失敗する、または並行する `signOut` によってリフレッシュ結果が破棄される
- **THEN** リクエストはブロックされずに後続の処理（ページレンダリング等）に進む

#### Scenario: 確定的に無効なトークンは fail open の対象外
- **WHEN** `/stock-items` 以外の保護ルートで、セッション cookie は存在するが、トークンの署名検証失敗等により確定的に無効と判定される
- **THEN** fail open せず、未ログイン扱いとして扱う（`/login` へリダイレクトする）

#### Scenario: /stock-items では期限内のトークンはネットワーク通信なしで通過する
- **WHEN** 期限内のアクセストークンを含むセッション cookie を持つリクエストが `/stock-items` に届く
- **THEN** middleware は Supabase Auth と通信せず（JWKS の取得もせず）にリクエストを後続の処理に進める

**重要（アーキテクチャ上の注意）**: middleware のセッション確認は UX 向上のためのゲートであり、認可の境界ではない。サーバー側でデータを扱う経路（Server Component・Route Handler・Server Action 等）は、middleware を通過したことに関わらず、各経路が独立してセッション・認可を検証する SHALL。本 Requirement の改善（fail open の対象を狭めること）は、middleware 通過＝認可済みという前提を作るものではない。

### Requirement: middleware は未ログイン時に保護ルートから /login へリダイレクトする

`middleware.ts` は、有効なセッション cookie が無い状態で保護対象のルートにアクセスされた場合、`/login` へサーバー側でリダイレクトする SHALL。確定的に無効なセッション（`isDefinitelyUnauthenticated`）と判定されて redirect する場合、`sb-*-auth-token` 系のセッション cookie（`.0`, `.1` 等のチャンク分割された cookie を含む）を redirect レスポンス上で失効させる SHALL。これにより、client 側の cookie ベースのセッション判定（`getSession()`）が同じ無効な cookie を見て保護ルートへ押し戻す redirect ループを防ぐ。

#### Scenario: 未ログインで保護ルートにアクセスするとリダイレクトされる
- **WHEN** セッション cookie を持たないユーザーが `/stock-items` 等の保護ルートにアクセスする
- **THEN** クライアント側 JS の実行を待たずに `/login` へリダイレクトされる

#### Scenario: 確定的に無効なトークンによる redirect 時、セッション cookie が失効させられる
- **WHEN** 確定的に無効と判定されたセッション cookie（例: 署名検証失敗の `AuthInvalidJwtError`）を持つユーザーが保護ルートにアクセスする
- **THEN** `/login` へリダイレクトされ、かつそのレスポンスで `sb-*-auth-token` 系の cookie（チャンク分割されたものを含む）が失効（空値・即時期限切れ）した状態で返される

### Requirement: middleware は認証済みリクエストを後続の Server Component に伝える

`middleware.ts` は、リクエストを認証済みと判定した場合、後続の Server Component（`layout.tsx` 等）がセッションを再検証せずに初期状態を決められるよう、リクエストヘッダー `x-pp-authenticated: 1` を付与する SHALL。判定の根拠はパスによって異なる。`/stock-items` 以外の保護ルートでは `getClaims()` が確定的に認証済みと判定した場合（`data !== null`）、`/stock-items` では期限内のセッションが存在する場合（署名は未検証）とする。このヘッダーはクライアントが自ら送信した値を信頼してはならない MUST NOT——`middleware.ts` はリクエスト処理の最初でこのヘッダーを必ず一度削除してから、認証済みと判定した場合のみ改めて設定する MUST（クライアントによるなりすまし防止）。`EXCLUDED_PATHS`（`/login`, `/join`, `/auth/callback`, `/auth/clear-session`）ではセッションの判定自体を行わないため、このヘッダーは付与されない。

このヘッダーは「middleware がこのリクエストを認証済みと判定した」という一度きりの事実の伝達に限定される MUST。認可の境界にはならない（本ファイル冒頭の「重要」注記と同様、各経路が独立してセッション・認可を検証する原則は変わらない）。

#### Scenario: 認証済みリクエストにヘッダーが付与される
- **WHEN** `/stock-items` 以外の保護ルートで `getClaims()` が `data !== null` を返す、または `/stock-items` で期限内のセッションが存在する
- **THEN** リクエストヘッダーに `x-pp-authenticated: 1` が設定され、後続の Server Component から読み取れる

#### Scenario: クライアントが偽装したヘッダーは無効化される
- **WHEN** クライアントが `x-pp-authenticated: 1` を自らのリクエストに含めて送信するが、middleware の認証判定では未ログインまたは判定不能である
- **THEN** middleware はこのヘッダーを削除し、後続の Server Component には伝わらない

#### Scenario: 除外ルートではヘッダーが付与されない
- **WHEN** リクエスト先が `EXCLUDED_PATHS`（`/login` 等）に一致する
- **THEN** セッションの判定が行われないため、`x-pp-authenticated` ヘッダーは付与されない

### Requirement: OAuth サインインは PKCE + コールバックルートで完結する

OAuth サインインフローは、Google からのリダイレクト先を `/auth/callback` とし、同ルートで認可コードをセッションに交換して cookie に書き込む SHALL。

#### Scenario: 通常のログインで /stock-items に到達する
- **WHEN** `/login` から Google サインインを行う
- **THEN** `/auth/callback` を経由してセッションが確立され、`/stock-items` にリダイレクトされる

#### Scenario: 招待リンク経由のログインで元の join URL に戻る
- **WHEN** `/join?token=xxx` から Google サインインを行う
- **THEN** `/auth/callback` を経由してセッションが確立され、`/join?token=xxx` にリダイレクトされる

#### Scenario: コード交換に失敗した場合はエラー付きで /login に戻る
- **WHEN** `/auth/callback` での `exchangeCodeForSession` が失敗する
- **THEN** エラーメッセージ付きで `/login` にリダイレクトされる

### Requirement: /stock-items ではトークンの署名検証を Go API に委ねる

`/stock-items` へのリクエストでは、トークンの署名とグループ所属の検証を Go API が担う SHALL。SSR が Go API から在庫を取得したとき、Go API が 401 を返し、かつ cookie のアクセストークンが期限内である場合、そのトークンは確定的に無効とみなす MUST。この場合、在庫データを含む HTML を返さず、`sb-*-auth-token` 系のセッション cookie（チャンク分割されたものを含む）を失効させる `/auth/clear-session` を経由して `/login` へ送る SHALL。本番のストリーミング応答では、`/stock-items` の応答は 3xx ではなく 200 + HTML 内のリダイレクト（RSC ペイロードの redirect digest）になりうる。cookie のアクセストークンが期限切れである場合（middleware での更新が一時的な障害で失敗し、fail open で通過した場合）は、`/login` へリダイレクトしてはならない MUST NOT。

Go API は、トークンの検証に必要な鍵を解決できない場合（JWKS を取得できていない、または未知の kid）、401 ではなく 503 を返す SHALL。トークン自体に問題がある場合（署名が不正、期限切れ、必要なヘッダーが無い等）は 401 を返す SHALL。鍵の解決を最初に判定するので、kid を解決できないトークンは、期限切れや署名不正であっても 503 を返す SHALL。SSR は Go API の 503 を受けたとき、`/login` へリダイレクトしてはならず MUST NOT、セッション cookie も消さない。

#### Scenario: 署名が不正なトークンでは在庫が返らず /login へ送られる
- **WHEN** 期限内だが署名が不正なアクセストークンを含むセッション cookie で `/stock-items` にアクセスする
- **THEN** 応答は `/auth/clear-session` へのリダイレクト（3xx、または本番のストリーミング応答では 200 + HTML 内のリダイレクト）となり、セッション cookie は失効させられたうえで `/login` に着地し、在庫データは応答のどこにも含まれない

#### Scenario: 一時的な障害で期限切れのまま通過した場合はログアウトさせない
- **WHEN** アクセストークンが期限切れで、middleware での更新が一時的な障害で失敗し、`/stock-items` の SSR が Go API から 401 を受け取る
- **THEN** `/login` へはリダイレクトされず、セッション cookie も消されず、ページはクライアント側の取得にフォールバックして表示される

#### Scenario: Go API が鍵を解決できないときはログアウトさせない
- **WHEN** Go API が JWKS を取得できておらず（または未知の kid で）、期限内の正規のトークンで `/stock-items` にアクセスする
- **THEN** Go API は 503 を返し、`/login` へはリダイレクトされず、セッション cookie も消されず、在庫データは応答に含まれず、ページはクライアント側の取得にフォールバックする

#### Scenario: Go API は鍵を解決できない場合とトークンが不正な場合を区別する
- **WHEN** Go API の JWT 保護エンドポイントに、検証用の鍵ストアに存在しない kid のトークン、または鍵ストアの鍵で検証できない署名のトークンを送る
- **THEN** 前者には 503、後者には 401 が返り、どちらでも後続のハンドラは呼ばれない
