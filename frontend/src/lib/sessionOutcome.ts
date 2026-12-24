import {
  isAuthRefreshDiscardedError,
  isAuthRetryableFetchError,
} from "@supabase/supabase-js";

// セッション判定の結果。
// - authenticated: 認証済み（そのまま通す）
// - unauthenticated: 未ログイン確定（保護ルートなら cookie を消して /login）
// - undetermined: 判定不能（fail open。redirect しない）
export type SessionOutcome =
  "authenticated" | "unauthenticated" | "undetermined";

// getClaims() は、Supabase 側の一時的な障害
// （ネットワークエラー等）でも reject せず `{ data, error }` を resolve で返す
// （@supabase/auth-js の実装）。そのため「データが無い」ことだけを見て
// redirect すると、一時障害時に保護ルートのユーザー全員が /login に飛ばされて
// しまう（fail open 違反）。一方で、エラーの種類を見ずに常に fail open すると、
// セッションが明確に無効な場合まで通過させてしまう。判定基準:
//   - データあり                                   → 認証済み
//   - データなし && error === null                  → 本当に未ログイン
//   - データなし && error は Retryable/RefreshDiscarded → 判定不能（fail open）
//   - データなし && error はそれ以外                → 未ログイン確定扱い
// 例外が飛んだ場合の fail open は呼び出し側で扱う。
//
// AuthRefreshDiscardedError を fail open 側に含める理由: このエラーは
// 「サーバーはリフレッシュトークンのローテーションに成功したが、クライアントが
// ローテーション後のトークンを永続化する直前にローカルのセッション状態が
// 変わった（例: 別タブでの同時 signOut）ため保存を見送った」ことを示す
// （@supabase/auth-js の errors.js の doc comment より）。トークン自体が無効な
// わけではなく、次のリクエストで解消する一時的な競合状態。
export function classifySessionResult(
  hasSession: boolean,
  error: unknown,
): SessionOutcome {
  if (hasSession) return "authenticated";
  if (error === null || error === undefined) return "unauthenticated";
  if (isAuthRetryableFetchError(error) || isAuthRefreshDiscardedError(error)) {
    // fail open するが、原因不明のまま黙って保護ルートの認証チェックが
    // 無効化され続けると気づけない（持続的な Supabase 障害・設定ミス等）
    // ため、observability のためにログを残す。
    console.error(
      "middleware: getClaims resolved with an error, failing open (session refresh not confirmed)",
      error,
    );
    return "undetermined";
  }
  // Retryable でも RefreshDiscarded でもないエラー（例: AuthInvalidJwtError、
  // 無効な refresh token による AuthApiError）は、リトライしても解消しない
  // 「セッションが有効ではない」ケースとみなし、未ログイン確定として扱う。
  console.error(
    "middleware: getClaims resolved with a definitively invalid error, redirecting to /login",
    error,
  );
  return "unauthenticated";
}
