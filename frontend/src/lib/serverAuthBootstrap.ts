import { cookies } from "next/headers";
import { ACTIVE_GROUP_COOKIE_NAME } from "@/lib/activeGroupCookie";
import { isExpiredAt, readJwtClaims } from "@/lib/jwtClaims";
import { readAccessTokenFromCookies } from "@/lib/sessionCookie";

export type ServerAuthBootstrap = {
  initialAuthenticated: boolean;
  initialGroupId: string | undefined;
};

// セッション cookie のアクセストークンが期限内か（署名は検証しない）。
// cookie が無い・読めない・exp が無い・期限切れ（exp <= now）はすべて false。
async function hasUnexpiredSessionCookie(): Promise<boolean> {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (!supabaseUrl) return false;
  const cookieStore = await cookies();
  const accessToken = await readAccessTokenFromCookies(
    supabaseUrl,
    (name) => cookieStore.get(name)?.value,
  ).catch(() => null);
  if (!accessToken) return false;
  const { exp } = readJwtClaims(accessToken);
  return exp !== null && !isExpiredAt(exp, Math.floor(Date.now() / 1000));
}

// セッション cookie と、cookie に保存されたアクティブグループIDを読み、
// AuthProvider の初期状態を組み立てる（Issue #182）。
// initialAuthenticated は「セッション cookie から期限内のアクセストークンが
// 読めた」ことを表す、署名未検証の UX 上のヒントである（middleware が付与した
// ヘッダーは使わない。/stock-items は middleware を通らないため）。認可の根拠
// にはしない。データは各経路（Go API・middleware の getClaims()）が独立して
// 認可する。リクエストヘッダーは判定に使わない（偽装できるため）。
export async function getServerAuthBootstrap(): Promise<ServerAuthBootstrap> {
  const cookieStore = await cookies();

  const initialAuthenticated = await hasUnexpiredSessionCookie();
  const initialGroupId = cookieStore.get(ACTIVE_GROUP_COOKIE_NAME)?.value;

  return { initialAuthenticated, initialGroupId };
}
