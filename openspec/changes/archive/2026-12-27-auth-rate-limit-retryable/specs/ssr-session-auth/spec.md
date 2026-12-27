## ADDED Requirements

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
