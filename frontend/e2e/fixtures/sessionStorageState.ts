import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  createChunks,
  stringFromBase64URL,
  stringToBase64URL,
} from "@supabase/ssr";
import { createClient, type Session } from "@supabase/supabase-js";

// セッションを加工した Playwright の storageState を作る共通ヘルパー
// （sliding-refresh-skip-middleware e2e-design.md「E2E で状態を作る方法」）。
//
// 共有の `.auth/user.json` の refresh token は使わない。ブラウザでの更新により
// refresh token がローテーションされ、同じ refresh token を持つ他のテストが
// 再利用検知でセッションを失効させられるおそれがあるため、シナリオごとに
// signInWithPassword で新しいセッションを作る（decision-log 2026-09-10）。
// 同じ理由で signOut()（既定の scope: "global"）は呼ばない。

export const AUTH_TOKEN_COOKIE = /^sb-.+-auth-token(\.\d+)?$/;

export async function signInFreshSession(): Promise<{
  session: Session;
  groupId: string;
}> {
  const supabaseUrl = process.env.E2E_SUPABASE_URL;
  const supabaseAnonKey = process.env.E2E_SUPABASE_ANON_KEY;
  const testEmail = process.env.E2E_TEST_EMAIL;
  const testPassword = process.env.E2E_TEST_PASSWORD;
  if (!supabaseUrl || !supabaseAnonKey || !testEmail || !testPassword) {
    throw new Error("E2E env vars not set");
  }
  const groupFile = path.join(process.cwd(), ".auth", "group.json");
  const { id: groupId } = JSON.parse(fs.readFileSync(groupFile, "utf8")) as {
    id: string;
  };

  const supabase = createClient(supabaseUrl, supabaseAnonKey);
  const { data, error } = await supabase.auth.signInWithPassword({
    email: testEmail,
    password: testPassword,
  });
  if (error || !data.session) {
    throw new Error(`sign-in failed: ${error?.message}`);
  }
  return { session: data.session, groupId };
}

function splitJwt(token: string): [string, string, string] {
  const [header, payload, signature] = token.split(".");
  return [header, payload, signature];
}

// アクセストークンの署名部だけを同じ長さの乱数に置き換える。header / payload
// （`exp`）と `expires_at` は期限内のまま残す。署名を検証するのは Go API だけ。
export function forgeSignature(session: Session): Session {
  const [header, payload, signature] = splitJwt(session.access_token);
  const signatureBytes = Buffer.from(signature, "base64url").length;
  let forged = randomBytes(signatureBytes).toString("base64url");
  while (forged === signature) {
    forged = randomBytes(signatureBytes).toString("base64url");
  }
  const { exp } = JSON.parse(
    Buffer.from(payload, "base64url").toString("utf8"),
  ) as { exp: number };
  if (exp <= Math.floor(Date.now() / 1000) + 60) {
    throw new Error("access token is about to expire; forged test is invalid");
  }
  return { ...session, access_token: `${header}.${payload}.${forged}` };
}

// アクセストークンの `exp` と、セッションの `expires_at` の両方を過去にする。
// refresh token は実物のまま。片方だけでは期限切れの回を再現できない:
// - `expires_at` だけ過去 → JWT は本物のままなので SSR は期限内とみなして
//   Go API から在庫を取得してしまう
// - JWT の `exp` だけ過去 → ブラウザは `expires_at` を見て更新を省き、署名の
//   無効なトークンをそのまま Go API に送って 401 を受ける
// payload を書き換えるので署名は無効になるが、期限切れのトークンはどこにも
// 送られないので問題ない。
export function expireAccessToken(session: Session, secondsAgo = 60): Session {
  const expiredAt = Math.floor(Date.now() / 1000) - secondsAgo;
  const [header, payload, signature] = splitJwt(session.access_token);
  const claims = JSON.parse(
    Buffer.from(payload, "base64url").toString("utf8"),
  ) as Record<string, unknown>;
  const newPayload = Buffer.from(
    JSON.stringify({ ...claims, exp: expiredAt }),
  ).toString("base64url");
  return {
    ...session,
    access_token: `${header}.${newPayload}.${signature}`,
    expires_at: expiredAt,
    expires_in: 0,
  };
}

// refresh token を乱数の文字列に置き換える。Supabase は 400（Refresh Token Not
// Found）を返す。失効済みの本物の refresh token は signOut() が要るので使わない。
export function withInvalidRefreshToken(session: Session): Session {
  return {
    ...session,
    refresh_token: randomBytes(8).toString("hex"),
  };
}

// session を `sb-{ref}-auth-token` cookie（大きければ `.0` `.1`…）にした
// storageState。chunkSize を小さく渡すと、セッションの大きさに関係なく分割される。
export function buildStorageState({
  session,
  groupId,
  origin,
  chunkSize,
}: {
  session: Session;
  groupId: string;
  origin: string;
  chunkSize?: number;
}) {
  const supabaseUrl = process.env.E2E_SUPABASE_URL;
  if (!supabaseUrl) throw new Error("E2E env vars not set");
  const projectRef = new URL(supabaseUrl).hostname.split(".")[0];
  const cookieKey = `sb-${projectRef}-auth-token`;
  const originUrl = new URL(origin);
  const expires = Math.floor(Date.now() / 1000) + 60 * 60;
  const cookieBase = {
    domain: originUrl.hostname,
    path: "/",
    expires,
    httpOnly: false,
    secure: originUrl.protocol === "https:",
    sameSite: "Lax" as const,
  };
  const chunks = createChunks(
    cookieKey,
    `base64-${stringToBase64URL(JSON.stringify(session))}`,
    chunkSize,
  );

  return {
    cookies: [
      ...chunks.map((chunk) => ({
        ...cookieBase,
        name: chunk.name,
        value: chunk.value,
      })),
      { ...cookieBase, name: "pantry-panel-active-group", value: groupId },
    ],
    origins: [
      {
        origin: originUrl.origin,
        localStorage: [
          { name: "pantry-panel:active-group-id", value: groupId },
        ],
      },
    ],
  };
}

// ブラウザの cookie から、アクセストークンの exp（秒）を読む。cookie が無い・
// 読めなければ null。
export function readAccessTokenExpFromCookies(
  cookies: { name: string; value: string }[],
): number | null {
  const chunks = cookies
    .filter((c) => AUTH_TOKEN_COOKIE.test(c.name))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  if (chunks.length === 0) return null;
  try {
    const raw = chunks.map((c) => c.value).join("");
    const json = raw.startsWith("base64-")
      ? stringFromBase64URL(raw.slice("base64-".length))
      : raw;
    const { access_token } = JSON.parse(json) as { access_token: string };
    const payload = JSON.parse(
      Buffer.from(access_token.split(".")[1], "base64url").toString("utf8"),
    ) as { exp?: number };
    return typeof payload.exp === "number" ? payload.exp : null;
  } catch {
    return null;
  }
}
