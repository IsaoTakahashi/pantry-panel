// @supabase/ssr の cookie 名パターン。project ref を含むため固定名では
// 拾えず、かつ大きなセッションはチャンク分割される（`.0`, `.1` ...）ため
// 数値サフィックスも許容する（Issue #260）。
export const AUTH_TOKEN_COOKIE_PATTERN = /^sb-.+-auth-token(\.\d+)?$/;

// @supabase/ssr の既定の cookie 名 `sb-{project-ref}-auth-token`。project ref は
// Supabase URL のホスト名の先頭のラベル。URL として読めなければ null。
export function authTokenCookieName(supabaseUrl: string): string | null {
  try {
    return `sb-${new URL(supabaseUrl).hostname.split(".")[0]}-auth-token`;
  } catch {
    return null;
  }
}
