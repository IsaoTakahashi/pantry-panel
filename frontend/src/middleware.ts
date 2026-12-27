import type { CookieMethodsServer, CookieOptions } from "@supabase/ssr";
import { type NextRequest, NextResponse } from "next/server";
import { AUTH_TOKEN_COOKIE_PATTERN } from "@/lib/authCookie";
import {
  classifySessionResult,
  type SessionOutcome,
} from "@/lib/sessionOutcome";
import { createSupabaseServerClient } from "@/lib/supabaseServerClient";

// 保護対象ルート（有効なセッション cookie が無ければ /login へリダイレクトする）。
// `/` は page.tsx が即座に /stock-items へ redirect() するため、保護対象に含める
// （そうしないと未ログインユーザーが /login に着地するまでに無駄なリダイレクトを
// 一往復挟むことになる）。
// /stock-items は matcher から外してあり（このファイル末尾の config）、
// middleware を通らない。未ログイン時の /login への送出は next.config.ts の
// redirects が担う。
const PROTECTED_PATHS = ["/", "/invite", "/no-group"];

// 認証と無関係なルート。ここに一致する場合は redirect 判定はもちろん、
// セッションリフレッシュ（Supabase への問い合わせ）自体も行わない。
// - /auth/callback は OAuth コールバックルートであり、ここで余計な処理を
//   挟んで壊してはならない。
// - /auth/clear-session は auth cookie を失効させて /login へ送る Route
//   Handler（page が Go API の 401 を受けたときの遷移先）。ここをセッション
//   判定に通すと、判定結果次第で middleware 自身が別の場所へリダイレクトし、
//   cookie を消す前に遷移がループしうるため除外する。
const EXCLUDED_PATHS = [
  "/login",
  "/join",
  "/auth/callback",
  "/auth/clear-session",
];

// セッション判定（getClaims()）の上限時間（Issue #393 design D5）。auth-js は
// 更新が一時障害で失敗すると最大約 25 秒再試行するので、Vercel の middleware の
// 応答時間の上限に当たらないよう打ち切って判定不能として通す。
const CLAIMS_TIMEOUT_MS = 5_000;

function matchesPath(pathname: string, paths: string[]): boolean {
  return paths.some(
    (path) => pathname === path || pathname.startsWith(`${path}/`),
  );
}

// stock-items-ttfb-reduction Phase 0 で追加した観測性。本番での TTFB 内訳を
// 実測するため、セッション判定の所要時間を Server-Timing に載せる。
// Server-Timing はレスポンスヘッダーとして仕様化された形式
// （`<name>;dur=<ミリ秒>`、複数区間はカンマ区切り）に従う。
function appendServerTiming(
  res: NextResponse,
  name: string,
  durationMs: number,
): void {
  const entry = `${name};dur=${durationMs.toFixed(1)}`;
  const existing = res.headers.get("Server-Timing");
  res.headers.set("Server-Timing", existing ? `${existing}, ${entry}` : entry);
}

export async function middleware(request: NextRequest) {
  let response = NextResponse.next({ request });
  // setAll() が実際に呼ばれて cookie を書き換えた場合の Cache-Control 等の
  // header を控えておく。/login へリダイレクトする場合は response とは別の
  // NextResponse インスタンスを作るため、header・cookie をそちらにも
  // 反映しないと、書き換え結果（リフレッシュ後の新トークン、または失効
  // セッションのクリア）がブラウザに届かなくなる。
  let cacheHeaders: Record<string, string> = {};
  // setAll() は1リクエスト中に複数回呼ばれる可能性がある。response を
  // NextResponse.next({ request }) で毎回作り直すと、そのたびに Set-Cookie が
  // 空の状態からになるため、それまでの呼び出し分の cookie を累積しておき
  // 再構築のたびに全件書き直す（1回分だけ反映して他を黙って失う事故を防ぐ）。
  const pendingCookies: {
    name: string;
    value: string;
    options: CookieOptions;
  }[] = [];

  if (matchesPath(request.nextUrl.pathname, EXCLUDED_PATHS)) {
    return response;
  }

  const cookieMethods: CookieMethodsServer = {
    getAll() {
      return request.cookies.getAll();
    },
    setAll(cookiesToSet, headers) {
      // request にも書き戻すことで、この同一 middleware 実行内で以降 cookie を
      // 読む処理（例: 後続の supabase 呼び出し）が更新後の値を見られるようにする。
      for (const { name, value } of cookiesToSet) {
        request.cookies.set(name, value);
      }
      pendingCookies.push(...cookiesToSet);
      // response は request の最新状態を元に作り直す。NextResponse.next() を
      // 呼び直さないと、リフレッシュ後の cookie がブラウザに一切返らない
      // （supabaseServerClient.ts の JSDoc が警告する「setAll 誤実装」の一種）。
      response = NextResponse.next({ request });
      for (const { name, value, options } of pendingCookies) {
        response.cookies.set(name, value, options);
      }
      // 認証 cookie を含むレスポンスが CDN・リバースプロキシにキャッシュされ、
      // 別ユーザーに漏洩することを防ぐための header（Cache-Control 等）。
      // cookie 書き込みだけに使って捨てると事故るため必ず反映する。
      for (const [key, value] of Object.entries(headers)) {
        response.headers.set(key, value);
      }
      // @supabase/ssr は setAll のたびに同じ固定内容（Cache-Control 等）を渡す
      // ため上書きでも実害はないが、その内部実装への暗黙の依存を無くすため
      // 上書きではなくマージしておく。
      cacheHeaders = { ...cacheHeaders, ...headers };
    },
  };
  // 判定を打ち切ったときに中断する。中断後、このリクエストのクライアントは
  // Supabase Auth に要求を出さない。打ち切った後に auth-js の再試行が更新に
  // 成功すると、入れ替わったリフレッシュトークンが cookie に書かれずに捨てられ、
  // 古いトークンの使い回しでセッションごと失効しうるため（design D5）。
  const claimsAbort = new AbortController();
  const supabase = createSupabaseServerClient(
    cookieMethods,
    claimsAbort.signal,
  );

  // Supabase env vars が未設定の場合は fail open（REST CRUD など他の箇所と同じ convention）。
  if (!supabase) return response;

  // getClaims()（必要ならリフレッシュしたうえで署名を検証する）。クライアントを
  // 生成しただけではリフレッシュは走らないため、この呼び出しが必須。
  // middleware は Go API を呼ばない。
  let outcome: SessionOutcome;
  const claimsStart = performance.now();
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<"timeout">((resolve) => {
    timeoutId = setTimeout(() => resolve("timeout"), CLAIMS_TIMEOUT_MS);
  });
  try {
    const result = await Promise.race([supabase.auth.getClaims(), timedOut]);
    if (result === "timeout") {
      // 判定不能として通す。リダイレクトも cookie の書き換えもしない。
      claimsAbort.abort();
      console.warn(
        `middleware: getClaims did not finish within ${CLAIMS_TIMEOUT_MS}ms, failing open (session refresh not confirmed)`,
      );
      outcome = "undetermined";
    } else {
      outcome = classifySessionResult(result.data !== null, result.error);
    }
  } catch (err) {
    // リフレッシュ処理自体が例外を投げても fail open。未ログイン扱いにはせず、
    // 「セッション状態が確認できなかった」として素通りさせる（保護ルートで
    // あってもリフレッシュ失敗だけを理由に /login へは飛ばさない）。
    console.error(
      "middleware: getClaims threw, failing open (session refresh not confirmed)",
      err,
    );
    outcome = "undetermined";
  } finally {
    clearTimeout(timeoutId);
  }
  const claimsDurationMs = performance.now() - claimsStart;

  appendServerTiming(response, "claims", claimsDurationMs);

  if (
    outcome === "unauthenticated" &&
    matchesPath(request.nextUrl.pathname, PROTECTED_PATHS)
  ) {
    const loginUrl = new URL("/login", request.url);
    const redirectResponse = NextResponse.redirect(loginUrl);
    // setAll() で書き込まれた cookie（リフレッシュ結果や、失効セッションの
    // クリア）を redirect 用の新しい NextResponse にも引き継ぐ。ここで
    // response 側にしか反映しないと、上記の書き換えが黙って失われる。
    for (const cookie of response.cookies.getAll()) {
      redirectResponse.cookies.set(cookie);
    }
    // ブラウザ側の createBrowserClient（supabaseClient.ts）は middleware と
    // 同じ cookie ストアを読むため、失効させずに残すと未ログイン確定後も
    // ブラウザがセッションありと誤判定し、/login → 保護ルートへ押し戻す
    // redirect ループになる（Issue #260）。上記コピーループの後に実行する
    // 必要がある（先に実行すると setAll で書かれた生きた認証 cookie で上書きされる）。
    for (const cookie of request.cookies.getAll()) {
      if (AUTH_TOKEN_COOKIE_PATTERN.test(cookie.name)) {
        redirectResponse.cookies.set(cookie.name, "", {
          path: "/",
          maxAge: 0,
        });
      }
    }
    for (const [key, value] of Object.entries(cacheHeaders)) {
      redirectResponse.headers.set(key, value);
    }
    appendServerTiming(redirectResponse, "claims", claimsDurationMs);
    return redirectResponse;
  }

  return response;
}

export const config = {
  matcher: [
    /*
     * 以下を除く全パスにマッチする:
     * - _next/static, _next/image（Next.js 内部アセット）
     * - favicon.ico, manifest.webmanifest, icon-192.png, icon-512.png, icon.svg, sw.js
     *   （Serwist の pre-cache 対象・PWA アセット。next.config.ts 参照）
     * - stock-items（完全一致のみ。`$` で終端するので /stock-items/abc や
     *   /stock-itemsx は対象のまま）。middleware は Vercel 上で Edge（SIN）として
     *   動き、経由するだけで約 85ms かかる。/stock-items のトークン更新は
     *   クライアントが行い、未ログイン時の /login への送出は next.config.ts の
     *   redirects が担う（sliding-refresh-skip-middleware design.md D1/D2）
     * - api（/api/health, /api/warm/stock-items を含む。実 API は Go/Lambda
     *   側の別サービスであり、このアプリの /api/* は health check・warm-up
     *   用のルートのみ。認証不要。/api/warm/stock-items は自前の共有シークレット
     *   検証で保護される）
     */
    "/((?!_next/static|_next/image|favicon\\.ico|manifest\\.webmanifest|icon-192\\.png|icon-512\\.png|icon\\.svg|sw\\.js|api/|stock-items$).*)",
  ],
};
