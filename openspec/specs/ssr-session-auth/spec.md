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

`middleware.ts` は、`/stock-items` を除く全ページリクエストに対してセッション cookie のリフレッシュを試みる SHALL。`/stock-items`（完全一致）へのリクエストでは middleware を実行しない SHALL（このパスのセッションの扱いは Requirement「`/stock-items` ではトークンの署名検証を Go API に委ねる」と「クライアントはアクセストークンを期限前に更新する」を参照）。**セッション状態を確定できない場合**（ネットワーク障害等の retryable なエラー、または並行する `signOut` によりリフレッシュ結果が破棄された場合）は、リクエストの処理を継続する MUST（fail open）。一方、**トークンが確定的に無効と判定された場合**（署名検証失敗、refresh token の無効等）は、fail open の対象としない MUST NOT——未ログイン扱いとして扱い、保護ルートであれば通常の未ログインリダイレクト（次の Requirement）に従う。

#### Scenario: 有効なセッションはリフレッシュされる
- **WHEN** 有効なセッション cookie を持つユーザーが `/stock-items` 以外のページに遷移する
- **THEN** セッション cookie が最新の状態にリフレッシュされる

#### Scenario: リフレッシュ失敗時もリクエストを継続する（fail open は retryable なエラー・discard 系のレースに限る）
- **WHEN** `/stock-items` 以外のページで、セッションリフレッシュ処理が一時的な障害（ネットワーク断・Supabase 側の retryable なエラー等）で失敗する、または並行する `signOut` によってリフレッシュ結果が破棄される
- **THEN** リクエストはブロックされずに後続の処理（ページレンダリング等）に進む

#### Scenario: 確定的に無効なトークンは fail open の対象外
- **WHEN** `/stock-items` 以外の保護ルートで、セッション cookie は存在するが、トークンの署名検証失敗等により確定的に無効と判定される
- **THEN** fail open せず、未ログイン扱いとして扱う（`/login` へリダイレクトする）

#### Scenario: /stock-items では期限内のトークンはネットワーク通信なしで通過する
- **WHEN** 期限内のアクセストークンを含むセッション cookie を持つリクエストが `/stock-items` に届く
- **THEN** middleware は実行されず、Supabase Auth との通信も応答の `Server-Timing` の `claims` も発生しない

#### Scenario: /stock-items では期限切れのトークンでも middleware は実行されない
- **WHEN** 期限切れのアクセストークンを含むセッション cookie を持つリクエストが `/stock-items` に届く
- **THEN** middleware は実行されず、サーバー側でトークンの更新は行われない（応答に新しいセッション cookie は含まれない）

**重要（アーキテクチャ上の注意）**: middleware のセッション確認は UX 向上のためのゲートであり、認可の境界ではない。サーバー側でデータを扱う経路（Server Component・Route Handler・Server Action 等）は、middleware を通過したことに関わらず、各経路が独立してセッション・認可を検証する SHALL。本 Requirement の改善（fail open の対象を狭めること）は、middleware 通過＝認可済みという前提を作るものではない。

### Requirement: middleware は未ログイン時に保護ルートから /login へリダイレクトする

`/stock-items` 以外の保護ルートでは、有効なセッション cookie が無い状態でアクセスされた場合、`middleware.ts` が `/login` へサーバー側でリダイレクトする SHALL。`/stock-items` では middleware を実行しないため、セッション cookie（`sb-{project-ref}-auth-token`、またはチャンク分割された `sb-{project-ref}-auth-token.0`）がどちらも無いリクエストを、ルーティングのリダイレクト規則で `/login` へサーバー側でリダイレクトする SHALL。`/stock-items` でセッション cookie はあるが、壊れていて読めない、または refresh token が無効でセッションを確立できない場合は、サーバー側ではリダイレクトしない。クライアントが未ログインと確定したあと、ログインへの導線を表示する（`auth-guard` capability の受動的セッション喪失のフォールバック）SHALL。確定的に無効なセッション（`isDefinitelyUnauthenticated`）と判定されて middleware が redirect する場合、`sb-*-auth-token` 系のセッション cookie（`.0`, `.1` 等のチャンク分割された cookie を含む）を redirect レスポンス上で失効させる SHALL。これにより、client 側の cookie ベースのセッション判定（`getSession()`）が同じ無効な cookie を見て保護ルートへ押し戻す redirect ループを防ぐ。

#### Scenario: 未ログインで保護ルートにアクセスするとリダイレクトされる
- **WHEN** セッション cookie を持たないユーザーが `/stock-items` 等の保護ルートにアクセスする
- **THEN** クライアント側 JS の実行を待たずに `/login` へリダイレクトされる

#### Scenario: チャンク分割されたセッション cookie だけを持つユーザーはリダイレクトされない
- **WHEN** `sb-{project-ref}-auth-token.0`（と `.1` 以降）だけを持ち、分割されていない `sb-{project-ref}-auth-token` を持たないユーザーが `/stock-items` にアクセスする
- **THEN** `/login` へはリダイレクトされず、`/stock-items` が描画される

#### Scenario: 確定的に無効なトークンによる redirect 時、セッション cookie が失効させられる
- **WHEN** 確定的に無効と判定されたセッション cookie（例: 署名検証失敗の `AuthInvalidJwtError`）を持つユーザーが `/stock-items` 以外の保護ルートにアクセスする
- **THEN** `/login` へリダイレクトされ、かつそのレスポンスで `sb-*-auth-token` 系の cookie（チャンク分割されたものを含む）が失効（空値・即時期限切れ）した状態で返される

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

`/stock-items` へのリクエストでは、トークンの署名とグループ所属の検証を Go API が担う SHALL。SSR は、セッション cookie のアクセストークンが期限切れの場合、Go API を呼ばずに初期在庫なしで描画する SHALL。このとき `/login` へリダイレクトしてはならず MUST NOT、セッション cookie も消さない。クライアントがトークンを更新したうえで在庫を取得する。SSR が Go API から在庫を取得したとき、Go API が 401 を返し、かつ cookie のアクセストークンが期限内である場合、そのトークンは確定的に無効とみなす MUST。この場合、在庫データを含む HTML を返さず、`sb-*-auth-token` 系のセッション cookie（チャンク分割されたものを含む）を失効させる `/auth/clear-session` を経由して `/login` へ送る SHALL。本番のストリーミング応答では、`/stock-items` の応答は 3xx ではなく 200 + HTML 内のリダイレクト（RSC ペイロードの redirect digest）になりうる。

クライアントでのトークンの更新が確定的なエラー（refresh token の無効等）で失敗した場合、ユーザーは未ログインとして扱われ、ログインへの導線が表示される SHALL。このとき保護ルートと `/login` の間でリダイレクトを繰り返してはならない MUST NOT。

Go API は、トークンの検証に必要な鍵を解決できない場合（JWKS を取得できていない、または未知の kid）、401 ではなく 503 を返す SHALL。トークン自体に問題がある場合（署名が不正、期限切れ、必要なヘッダーが無い等）は 401 を返す SHALL。鍵の解決を最初に判定するので、kid を解決できないトークンは、期限切れや署名不正であっても 503 を返す SHALL。SSR は Go API の 503 を受けたとき、`/login` へリダイレクトしてはならず MUST NOT、セッション cookie も消さない。

#### Scenario: 署名が不正なトークンでは在庫が返らず /login へ送られる
- **WHEN** 期限内だが署名が不正なアクセストークンを含むセッション cookie で `/stock-items` にアクセスする
- **THEN** 応答は `/auth/clear-session` へのリダイレクト（3xx、または本番のストリーミング応答では 200 + HTML 内のリダイレクト）となり、セッション cookie は失効させられたうえで `/login` に着地し、在庫データは応答のどこにも含まれない

#### Scenario: 期限切れのトークンでは SSR が Go API を呼ばず、クライアントが更新して表示する
- **WHEN** アクセストークンが期限切れで、refresh token は有効なセッション cookie を持つユーザーが `/stock-items` にアクセスする
- **THEN** SSR は Go API を呼ばずに初期在庫なしで描画し、`/login` へはリダイレクトされず、クライアントがトークンを更新したうえで在庫を取得して表示する

#### Scenario: 一時的な障害で期限切れのまま通過した場合はログアウトさせない
- **WHEN** アクセストークンが期限切れで、クライアントでのトークン更新が一時的な障害（ネットワーク断・Supabase 側の retryable なエラー等）で失敗する
- **THEN** `/login` へはリダイレクトされず、セッション cookie も消されない。クライアントが更新をあきらめるまでの間やそのあとはログインへの導線が表示されることがあるが、再読み込みすると更新と在庫の取得が再試行され、障害が解消していれば在庫が表示される

#### Scenario: refresh token が無効なときはログインへの導線が出て、リダイレクトを繰り返さない
- **WHEN** アクセストークンが期限切れで、refresh token も無効（失効済み等）なセッション cookie を持つユーザーが `/stock-items` にアクセスする
- **THEN** クライアントでの更新が失敗したあと、ユーザーは未ログインとして扱われてログインへの導線が表示され、保護ルートと `/login` の間のリダイレクトは繰り返されない

#### Scenario: Go API が鍵を解決できないときはログアウトさせない
- **WHEN** Go API が JWKS を取得できておらず（または未知の kid で）、期限内の正規のトークンで `/stock-items` にアクセスする
- **THEN** Go API は 503 を返し、`/login` へはリダイレクトされず、セッション cookie も消されず、在庫データは応答に含まれず、ページはクライアント側の取得にフォールバックする

#### Scenario: Go API は鍵を解決できない場合とトークンが不正な場合を区別する
- **WHEN** Go API の JWT 保護エンドポイントに、検証用の鍵ストアに存在しない kid のトークン、または鍵ストアの鍵で検証できない署名のトークンを送る
- **THEN** 前者には 503、後者には 401 が返り、どちらでも後続のハンドラは呼ばれない

### Requirement: Server Component はセッション cookie から初期の認証状態を決める

Server Component（`layout.tsx` 等）は、リクエストのセッション cookie から読み取れるアクセストークンが期限内かどうかで、画面の初期の認証状態を決める SHALL。この判定はネットワーク通信を行わず、署名も検証しない。UX 上の初期状態を決めるためだけに使い、認可の根拠にしてはならない MUST NOT（各経路が独立してセッション・認可を検証する原則は変わらない）。リクエストヘッダー（`x-pp-authenticated` を含む）の値を判定に使ってはならない MUST NOT。

#### Scenario: 期限内のセッション cookie があれば認証済みの初期状態で描画される
- **WHEN** 期限内のアクセストークンを含むセッション cookie（分割されていない 1 個、または複数の chunk）を持つユーザーが `/stock-items` にアクセスする
- **THEN** 画面は認証済みの初期状態で描画され、SSR が取得した在庫が初期 HTML に含まれる

#### Scenario: 期限切れ・読めない cookie では未認証の初期状態になる
- **WHEN** セッション cookie のアクセストークンが期限切れ、または cookie が壊れていて読み取れない状態でページにアクセスする
- **THEN** 画面は未認証の初期状態で描画され、クライアントがセッションを確定してから表示を切り替える

#### Scenario: 偽装したヘッダーは初期状態に影響しない
- **WHEN** セッション cookie を持たない（または期限切れの）クライアントが `x-pp-authenticated: 1` を自らのリクエストに含めて送信する
- **THEN** 画面は未認証の初期状態で描画される

### Requirement: クライアントはアクセストークンを期限前に更新する

クライアントは、アプリの起動時と、画面が非表示から表示に戻ったときに、アクセストークンの発行から有効期限の半分以上が経過していれば、トークンを更新する SHALL。しきい値はトークン自身の発行時刻と有効期限から計算する SHALL（有効期限の設定を変えてもコードの変更は要らない）。更新は在庫の描画を待たせてはならない MUST NOT。更新が失敗しても、画面の表示や操作を妨げてはならない MUST NOT（次の機会に再試行される）。

#### Scenario: 発行から有効期限の半分以上たったトークンは裏で更新される
- **WHEN** 発行から有効期限の半分以上が経過した（期限内の）アクセストークンを持つユーザーがアプリを開く、または画面に戻る
- **THEN** 在庫の表示を待たせずにトークンが更新され、新しいトークンがセッション cookie に保存される

#### Scenario: 発行から間もないトークンは更新されない
- **WHEN** 発行から有効期限の半分が経過していないアクセストークンを持つユーザーがアプリを開く、または画面に戻る
- **THEN** トークンの更新は行われない

#### Scenario: 更新に失敗しても表示は続く
- **WHEN** 裏でのトークン更新がネットワーク障害等で失敗する
- **THEN** 画面の表示と操作はそのまま続き、ユーザーはログアウトされない（トークンが期限内のあいだ）

### Requirement: Supabase Auth の 429 を一時障害として扱う
Supabase Auth（`<SUPABASE_URL>/auth/v1/` 配下）が 429（回数の制限）を返した場合、ブラウザとサーバーの Supabase クライアントは、それを通信エラーや 5xx と同じ一時障害として扱う SHALL。429 を理由にセッション cookie を消してはならない MUST NOT。middleware は 429 を理由に未認証と判定してはならず MUST NOT、`/login` へリダイレクトしない。429 を一時障害として扱ったことは、元の状態が 429 だったと分かる形でログに残す SHALL。Supabase Auth 以外（Realtime、REST、Storage）への要求の応答は変えない MUST NOT。

#### Scenario: 期限切れのトークンの更新に 429 が返る（middleware）
- **WHEN** アクセストークンが期限切れでリフレッシュトークンは有効なユーザーが保護ページ（`/`、`/invite`、`/no-group`）を開き、トークンの更新に Supabase Auth が 429 を返す
- **THEN** middleware は `/login` へリダイレクトせず、セッション cookie を消さない

#### Scenario: JWKS の取得に 429 が返る（middleware）
- **WHEN** 期限内の正しいトークンを持つユーザーが保護ページを開き、middleware が `/.well-known/jwks.json` を取りに行って 429 が返る
- **THEN** middleware は `/login` へリダイレクトせず、セッション cookie を消さない

#### Scenario: ブラウザでのトークンの更新に 429 が返る
- **WHEN** ブラウザがアクセストークンを更新しようとして、Supabase Auth が 429 を返す
- **THEN** セッションは残り、更新の失敗は一時的なもの（オフラインと同じ扱い）として扱われ、ログアウトに進まない

#### Scenario: 429 が収まった後
- **WHEN** 429 を受けた後に Supabase Auth が回復し、次の機会にトークンの更新を試す
- **THEN** リフレッシュトークンでトークンが更新され、ユーザーはログインし直さずに使い続けられる

#### Scenario: 429 の後はしばらく更新の要求を送らない
- **WHEN** トークンの更新に Supabase Auth が 429 を返した後、30 秒（`Retry-After` がそれより長ければその秒数、上限 120 秒）以内に同じクライアントがトークンの更新を試す
- **THEN** 更新の要求は Supabase Auth に送られず、一時障害として失敗する。ログイン・ログアウト・JWKS の取得など、更新以外の要求は止めない

#### Scenario: middleware の判定が 5 秒を超える
- **WHEN** 保護ページへのリクエストで、middleware のセッション判定（トークンの更新や JWKS の取得を含む）が 5 秒以内に終わらない
- **THEN** middleware は判定不能として通し、`/login` へリダイレクトせず、セッション cookie も書き換えない。打ち切った後、そのリクエストは Supabase Auth に新しい要求を送らない

#### Scenario: Supabase Auth 以外の 429
- **WHEN** Supabase Auth 以外のエンドポイントが 429 を返す
- **THEN** 応答の状態は 429 のまま呼び出し側に渡る

#### Scenario: リフレッシュトークンが本当に拒否された
- **WHEN** 期限切れのトークンの更新に、Supabase Auth が 429 以外の拒否（例: 無効なリフレッシュトークンへの 400）を返す
- **THEN** これまでどおりセッション cookie は消され、保護ページでは `/login` へリダイレクトされる
