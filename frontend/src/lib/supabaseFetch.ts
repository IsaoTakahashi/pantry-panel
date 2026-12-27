// Supabase クライアントに渡す fetch のラッパー（Issue #393）。
//
// auth-js は Supabase Auth の 429 を「更新の拒否」（AuthApiError）として扱い、
// 期限切れのアクセストークンを持つユーザーのセッション cookie を消す。
// 503 なら一時障害（AuthRetryableFetchError）として扱いセッションを残すので、
// Supabase Auth（<supabaseUrl>/auth/v1/）の 429 だけを 503 に読み替える。
// Realtime・REST・Storage の応答は変えない（design D1・D2）。

const RATE_LIMITED_STATUS_TEXT = "Service Unavailable (rate limited: 429)";

function requestUrl(input: RequestInfo | URL): URL {
  if (input instanceof Request) return new URL(input.url);
  return new URL(input);
}

function toServiceUnavailable(res: Response): Response {
  return new Response(res.body, {
    status: 503,
    statusText: RATE_LIMITED_STATUS_TEXT,
    headers: res.headers,
  });
}

// 更新の要求が 429 で返った後、更新の要求を送らない期限（design D4）。
// auth-js は更新が一時障害で失敗すると、30 秒（AUTO_REFRESH_TICK_DURATION_MS）
// に収まるまで再試行する。429 を 503 に読み替えるだけでは、制限中の
// エンドポイントへの要求が増えるので、期限まではネットワークに出さない。
// 期限は max(Retry-After, 30 秒)、上限 120 秒。ブラウザではタブごと、
// サーバーでは実行インスタンスごとに 1 つ。
const MIN_COOLDOWN_MS = 30_000;
const MAX_COOLDOWN_MS = 120_000;
let refreshBlockedUntil = 0;

// テストから期限を消すための関数（テスト以外からは使わない）。
export function resetRefreshCooldownForTest(): void {
  refreshBlockedUntil = 0;
}

// Auth の URL であることは呼び出し側で確かめてある前提。
function isRefreshRequest(url: URL): boolean {
  return (
    url.pathname.endsWith("/auth/v1/token") &&
    url.searchParams.get("grant_type") === "refresh_token"
  );
}

// Retry-After は秒数の形だけ読む。読めなければ 30 秒。
function cooldownMs(retryAfter: string | null): number {
  const seconds =
    retryAfter !== null && /^\d+$/.test(retryAfter.trim())
      ? Number(retryAfter.trim())
      : 0;
  return Math.min(Math.max(seconds * 1000, MIN_COOLDOWN_MS), MAX_COOLDOWN_MS);
}

function syntheticUnavailable(statusText: string): Response {
  return new Response(null, { status: 503, statusText });
}

/**
 * Supabase Auth の 429 を 503 に読み替える fetch を返す。
 *
 * 元の fetch は呼び出しのたびに globalThis.fetch を読む（テストの
 * vi.stubGlobal で差し替えられるように、読み込み時に固定しない）。
 *
 * @param signal middleware が判定を打ち切るときに中断する signal（design D5）。
 *   中断後の Auth の要求はネットワークに出さずに 503 を返し、送信中の Auth の
 *   要求には signal を渡して中断する。打ち切った後に auth-js の再試行が更新に
 *   成功し、新しいリフレッシュトークンが cookie に書かれずに捨てられるのを防ぐ。
 *   Auth 以外の要求には渡さない。
 */
export function createSupabaseFetch(
  supabaseUrl: string,
  signal?: AbortSignal,
): typeof fetch {
  // 要求の URL（new URL で正規化した href）と比べるので、こちらも正規化する。
  // 環境変数のホスト名が大文字、:443 の明示、末尾の / の有無に左右されない。
  const authPrefix = new URL("auth/v1/", supabaseUrl.replace(/\/*$/, "/")).href;

  return async (input, init) => {
    const url = requestUrl(input);
    const isAuth = url.href.startsWith(authPrefix);
    const isRefresh = isAuth && isRefreshRequest(url);
    if (isAuth && signal?.aborted) {
      return syntheticUnavailable("Service Unavailable (aborted)");
    }
    if (isRefresh && Date.now() < refreshBlockedUntil) {
      return syntheticUnavailable(RATE_LIMITED_STATUS_TEXT);
    }

    const res = await globalThis.fetch(
      input,
      isAuth && signal ? { ...init, signal } : init,
    );
    if (res.status !== 429 || !isAuth) return res;

    const retryAfter = res.headers.get("retry-after");
    if (isRefresh) refreshBlockedUntil = Date.now() + cooldownMs(retryAfter);
    // トークンや本文は出さない。クエリも除いてパスだけにする。
    console.warn(
      `supabaseFetch: Supabase Auth returned 429, treating as 503 (retryable) status=429 path=${url.pathname} retryAfter=${retryAfter ?? "none"}`,
    );
    return toServiceUnavailable(res);
  };
}
