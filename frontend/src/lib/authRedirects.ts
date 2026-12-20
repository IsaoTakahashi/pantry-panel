import type { NextConfig } from "next";
import { authTokenCookieName } from "./authCookie";

type Redirect = Awaited<
  ReturnType<NonNullable<NextConfig["redirects"]>>
>[number];

// next.config.ts の redirects に置く規則（sliding-refresh-skip-middleware
// design.md D2）。/stock-items は middleware を通らないため、セッション cookie が
// 無い（未ログイン）ときの /login への送出はここで行う。redirects は Vercel の
// ルーティング層で評価され、関数も middleware も起動しない。
//
// `missing` は「どれも存在しないときだけ一致」。分割なし（`sb-{ref}-auth-token`）
// と、チャンク分割（`sb-{ref}-auth-token.0`）のどちらかがあれば一致しない。
// cookie の中身（期限・壊れ）は見ない: cookie はあるが読めない場合は page が
// 在庫なしで描画し、クライアントがセッションを確定できなければ AuthGuard が
// ログインへの導線を出す。
// NEXT_PUBLIC_SUPABASE_URL が未設定（認証無効のローカル開発）なら規則を置かない。
export function stockItemsLoginRedirects(
  supabaseUrl: string | undefined,
): Redirect[] {
  const cookieName = supabaseUrl ? authTokenCookieName(supabaseUrl) : null;
  if (!cookieName) return [];
  return [
    {
      source: "/stock-items",
      missing: [
        { type: "cookie", key: cookieName },
        { type: "cookie", key: `${cookieName}.0` },
      ],
      destination: "/login",
      permanent: false,
    },
  ];
}
