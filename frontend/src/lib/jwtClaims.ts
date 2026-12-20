import { stringFromBase64URL } from "@supabase/ssr";

export type JwtClaims = {
  /** 有効期限（Unix 秒）。読めなければ null。 */
  exp: number | null;
  /** 発行時刻（Unix 秒）。読めなければ null。 */
  iat: number | null;
};

function asSeconds(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

// JWT payload の exp・iat（秒）を読む。署名は検証しない。サーバーでは 401 の
// 分岐判定・SSR で Go API を呼ぶかの事前判定・初期の認証状態、クライアントでは
// 更新の要否判定にだけ使う。トークンの正当性は Go API / Supabase が決める。
// 読み取れなければ該当の値が null（例外は投げない）。
export function readJwtClaims(token: string): JwtClaims {
  try {
    const payload = token.split(".")[1];
    if (!payload) return { exp: null, iat: null };
    const parsed: unknown = JSON.parse(stringFromBase64URL(payload));
    if (typeof parsed !== "object" || parsed === null) {
      return { exp: null, iat: null };
    }
    const { exp, iat } = parsed as { exp?: unknown; iat?: unknown };
    return { exp: asSeconds(exp), iat: asSeconds(iat) };
  } catch {
    return { exp: null, iat: null };
  }
}

// exp <= now を期限切れとする（getInitialStockItems と同じ境界）。
export function isExpiredAt(exp: number, nowSeconds: number): boolean {
  return exp <= nowSeconds;
}
