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

// テストから期限を消すための関数（1.3 で期限を足す）。
export function resetRefreshCooldownForTest(): void {}

/**
 * Supabase Auth の 429 を 503 に読み替える fetch を返す。
 *
 * 元の fetch は呼び出しのたびに globalThis.fetch を読む（テストの
 * vi.stubGlobal で差し替えられるように、読み込み時に固定しない）。
 */
export function createSupabaseFetch(supabaseUrl: string): typeof fetch {
  const authPrefix = `${supabaseUrl.replace(/\/+$/, "")}/auth/v1/`;

  return async (input, init) => {
    const res = await globalThis.fetch(input, init);
    const url = requestUrl(input);
    if (res.status !== 429 || !url.href.startsWith(authPrefix)) return res;

    // トークンや本文は出さない。クエリも除いてパスだけにする。
    console.warn(
      `supabaseFetch: Supabase Auth returned 429, treating as 503 (retryable) status=429 path=${url.pathname} retryAfter=${res.headers.get("retry-after") ?? "none"}`,
    );
    return toServiceUnavailable(res);
  };
}
