## Context

- `classifySessionResult(hasSession, error)`: `hasSession` なら authenticated。そうでなく `error` が `null` / `undefined` なら unauthenticated。`isAuthRetryableFetchError(error) || isAuthRefreshDiscardedError(error)` なら `console.error` を出して undetermined。それ以外は `console.error` を出して unauthenticated
- middleware は `getClaims()` を try で呼び、`classifySessionResult(data !== null, error)` で分類する。throw したら undetermined。保護ルート（`/`、`/invite`、`/no-group` とその配下）で unauthenticated なら、`setAll` で書かれた cookie を redirect のレスポンスに写したあと、request の認証 cookie（`AUTH_TOKEN_COOKIE_PATTERN` に一致）をすべて `maxAge: 0` にして `/login` へ redirect する。写す順序を逆にすると、`setAll` が認証 cookie に書いた生きた値で失効が上書きされる（#260 の注意）。`NextResponse.next({ request })` は request の cookie をレスポンスに写さないので（実測）、middleware.ts のコメントにある「request 由来の生きた cookie で上書き」は不正確。上書きするのは `setAll` で書いた値である
- `isAuthRetryableFetchError` などは `@supabase/supabase-js`（auth-js）の判定関数で、`__isAuthError` と `name` を見る。auth-js のエラークラスのインスタンスでなくても、同じ形のオブジェクトなら一致しうる
- #317 のモデル（`tools/auth-session`）は `frontend/src/middleware.ts` を `covered.tsv` でハッシュ管理しており、変更すると Formal の CI が「ずれ」（終了コード 2、警告）を出す。`tools/tla/test.sh` は `covered.tsv` のファイルがすべて `formal.yml` の `paths` にあることを検査する

## Goals / Non-Goals

**Goals:**
- `classifySessionResult` を単体で呼べるようにし、Issue #322 のプロパティ（全域性、fail open、認証済み、未認証の条件）を検証する
- middleware 全体で、unauthenticated の redirect が必ず認証 cookie を期限切れにすることを検証する
- モデルとの対応（`covered.tsv`、README、`formal.yml`）を壊さない

**Non-Goals:**
- 分類規則の変更（例: 429 を undetermined にする。モデルの「既知の穴 A」）
- `/stock-items` の経路（middleware を通らない）、クライアント側の判定（`AuthContext`）
- TLA+ モデルの変更

## Decisions

1. **切り出し先は `frontend/src/lib/sessionOutcome.ts`**。`SessionOutcome` 型と `classifySessionResult` を移し、コメント（判定基準、`AuthRefreshDiscardedError` を fail open に含める理由）も一緒に移す。middleware.ts の他の部分は変えない
   - 代案: middleware.ts のまま `export` する。Next.js の middleware ファイルから余計な export をするのは避けたいこと、Issue が別モジュールを指定していることから採らない
2. **エラーの生成器は auth-js の実際のクラスから作る**。`AuthRetryableFetchError`、`AuthRefreshDiscardedError` を fail open 側に、`AuthApiError`（status 400 / 401 / 403 / 429 / 500 など）、`AuthInvalidJwtError`、`AuthSessionMissingError`、`AuthUnknownError` などを確定的な側に置く。auth-js が export するクラスを使い、コンストラクタの引数は型定義で確かめる。加えて `Error`、`TypeError`、`Error` でない任意の値（文字列、数値、真偽値、オブジェクト、配列、`Symbol`）を混ぜる
3. **期待値は、エラーの生成器が付けるラベル（fail open 側か、確定的か、なしか）から求める**。`isAuthRetryableFetchError` を期待値の計算に使わない（実装の写しにしない）
4. **`console.error` は spy で黙らせる**。ログを出すかどうかはプロパティにしない（観測性の細部で、Issue の範囲外）
5. **middleware 全体のプロパティ**は、`middleware.test.ts` と同じく `createSupabaseServerClient` を mock し、`getClaims` の結果（session の有無 × エラー、または throw）と、request の cookie（認証 cookie の数・名前、無関係な cookie）、パス（保護ルート・それ以外）を生成する。unauthenticated × 保護ルートでは、redirect 先が `/login` で、失効させるべき認証 cookie がすべてレスポンスで `maxAge: 0`・空の値になっていることを確かめる。失効させるべきものは「request にあった認証 cookie」と「`setAll` で書いた認証 cookie」の和（`setAll` は `request.cookies` にも書くため）。写す順序の誤りは `setAll` が認証 cookie に生きた値を書いたときにしか見えないので、その入力を必ず生成する
6. **fast-check の書き方**は #325 と同じ。`import * as fc from "fast-check"`、`fc.assert` は async の `it` の中で `await`、`fc.sample` は `await` してオブジェクト引数（v5 では `fc.assert` が失敗時に reject された Promise を返すため）
7. **狙った入力が生成されていることを確かめる**（`fc.sample` で数えて `expect`）。分類は狙った分岐に固有の条件で決める（`specs/testing-decision-log.md` 2026-11-11）
8. **プロパティが実際に効くことを確かめる**。`sessionOutcome.ts` と `middleware.ts` を一時的に壊し（fail open に `AuthApiError` を含める、`RefreshDiscarded` を外す、`hasSession` より先にエラーを見る、`undefined` を判定不能にする（「確定的エラー扱い」は元の振る舞いと同じ等価ミューテーションなので使わない）、cookie の期限切れを外す、写す順序を逆にする、など）、該当するプロパティが落ちることを確認して戻す。一覧と期待は proposal.md の「テストの有効性確認」の表を正とする
10. **エラーの生成器の置き場所**: `sessionOutcome.property.test.ts` と `middleware.property.test.ts` の両方で使うので、`frontend/src/test-utils/authErrorArbitraries.ts` に置く（既存の `test-utils/fakeCacheStorage.ts` と同じ場所）
11. **middleware.ts のコメントの訂正**: `classifySessionResult` を移すついでに、写す順序のコメントを「`setAll` で書いた生きた認証 cookie で上書きされる」に直す。コードは変えない
9. **モデルの対応の更新**: `covered.tsv` に `frontend/src/lib/sessionOutcome.ts` を足し、`formal.yml` の `paths` にも足す。README の action 対応表の `ServeProtected` の行を `frontend/src/lib/sessionOutcome.ts` の `classifySessionResult` に直す。分類規則を変えていないことをテストと差分で確かめてから `tools/tla/check.sh --rehash tools/auth-session` を実行する。`tools/tla/test.sh` が通ることを確かめる

## Risks / Trade-offs

- [別セッションの Epic #315 が `tools/auth-session` を同時に変える] → 変更は `covered.tsv` の 2 行、README の 1 か所、`formal.yml` の 1 行に限る。衝突しても手で解ける大きさ
- [auth-js の更新でエラークラスや判定関数が変わる] → 実クラスから生成しているので、変わればテストが落ちる。モデルの README の表も見直す対象になる
- [middleware 全体のテストが Next.js の `NextResponse` の実装に依存する] → 既存の `middleware.test.ts` と同じ依存の範囲にとどめる
