import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createSupabaseFetch,
  resetRefreshCooldownForTest,
} from "./supabaseFetch";

// Supabase Auth の 429 を 503 に読み替えるラッパーのテスト（Issue #393、
// proposal の S-1）。スタブの fetch は vi.stubGlobal で差し替える。ラッパーは
// 呼び出しのたびに globalThis.fetch を読む前提。

const SUPABASE_URL = "https://example.supabase.co";
const REFRESH_URL = `${SUPABASE_URL}/auth/v1/token?grant_type=refresh_token`;
const RATE_LIMIT_BODY = JSON.stringify({
  code: "over_request_rate_limit",
  message: "Request rate limit reached",
});

function rateLimited(headers: Record<string, string> = {}): Response {
  return new Response(RATE_LIMIT_BODY, {
    status: 429,
    statusText: "Too Many Requests",
    headers: { "content-type": "application/json", ...headers },
  });
}

let fetchStub: ReturnType<typeof vi.fn>;
let warnSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  resetRefreshCooldownForTest();
  fetchStub = vi.fn();
  vi.stubGlobal("fetch", fetchStub);
  warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("createSupabaseFetch: Supabase Auth の 429", () => {
  it("503 に読み替え、本文とヘッダーを保ち、statusText で元が 429 だと分かる", async () => {
    fetchStub.mockResolvedValue(rateLimited({ "retry-after": "30" }));
    const supabaseFetch = createSupabaseFetch(SUPABASE_URL);

    const res = await supabaseFetch(REFRESH_URL, { method: "POST" });

    expect(res.status).toBe(503);
    expect(res.statusText).toContain("429");
    expect(res.headers.get("retry-after")).toBe("30");
    expect(res.headers.get("content-type")).toBe("application/json");
    expect(await res.text()).toBe(RATE_LIMIT_BODY);
  });

  it("warn を 1 回出し、429・パス・Retry-After を含め、クエリ・トークン・本文を含まない", async () => {
    fetchStub.mockResolvedValue(rateLimited({ "retry-after": "30" }));
    const supabaseFetch = createSupabaseFetch(SUPABASE_URL);

    await supabaseFetch(REFRESH_URL, {
      method: "POST",
      headers: { Authorization: "Bearer secret-access-token" },
      body: JSON.stringify({ refresh_token: "secret-refresh-token" }),
    });

    expect(warnSpy).toHaveBeenCalledTimes(1);
    const logged = warnSpy.mock.calls[0].map(String).join(" ");
    expect(logged).toContain("429");
    expect(logged).toContain("/auth/v1/token");
    expect(logged).toContain("30");
    expect(logged).not.toContain("grant_type");
    expect(logged).not.toContain("secret-access-token");
    expect(logged).not.toContain("secret-refresh-token");
    expect(logged).not.toContain("over_request_rate_limit");
  });

  it.each([
    ["string", (url: string) => url],
    ["URL", (url: string) => new URL(url)],
    ["Request", (url: string) => new Request(url, { method: "POST" })],
  ])("URL を %s で渡しても読み替える", async (_label, toInput) => {
    fetchStub.mockResolvedValue(rateLimited());
    const supabaseFetch = createSupabaseFetch(SUPABASE_URL);

    const res = await supabaseFetch(toInput(REFRESH_URL));

    expect(res.status).toBe(503);
  });

  it.each([
    ["末尾に / がある", `${SUPABASE_URL}/`],
    ["末尾に / がない", SUPABASE_URL],
    ["ホスト名が大文字の", "https://EXAMPLE.supabase.co"],
    ["ポート :443 を明示した", "https://example.supabase.co:443"],
  ])("supabaseUrl の%s場合も読み替える", async (_label, supabaseUrl) => {
    fetchStub.mockResolvedValue(rateLimited());
    const supabaseFetch = createSupabaseFetch(supabaseUrl);

    const res = await supabaseFetch(`${SUPABASE_URL}/auth/v1/user`);

    expect(res.status).toBe(503);
  });
});

describe("createSupabaseFetch: 読み替えない応答", () => {
  it.each([
    ["REST", `${SUPABASE_URL}/rest/v1/stock_items`],
    ["Storage", `${SUPABASE_URL}/storage/v1/object/x`],
    ["Supabase 以外", "https://api.example.com/auth/v1/token"],
    ["/auth/v1 で始まるが別のパス", `${SUPABASE_URL}/auth/v10/token`],
  ])("%s の 429 はそのまま返し、warn を出さない", async (_label, url) => {
    const original = rateLimited();
    fetchStub.mockResolvedValue(original);
    const supabaseFetch = createSupabaseFetch(SUPABASE_URL);

    const res = await supabaseFetch(url);

    expect(res).toBe(original);
    expect(res.status).toBe(429);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it.each([200, 400, 500])(
    "Auth の %i はそのまま返し、warn を出さない",
    async (status) => {
      const original = new Response("{}", { status });
      fetchStub.mockResolvedValue(original);
      const supabaseFetch = createSupabaseFetch(SUPABASE_URL);

      const res = await supabaseFetch(REFRESH_URL);

      expect(res).toBe(original);
      expect(warnSpy).not.toHaveBeenCalled();
    },
  );

  it("元の fetch が投げた例外をそのまま投げる", async () => {
    const error = new TypeError("Failed to fetch");
    fetchStub.mockRejectedValue(error);
    const supabaseFetch = createSupabaseFetch(SUPABASE_URL);

    await expect(supabaseFetch(REFRESH_URL)).rejects.toBe(error);
  });

  it("要求の引数をそのまま元の fetch に渡す", async () => {
    fetchStub.mockResolvedValue(new Response("{}"));
    const supabaseFetch = createSupabaseFetch(SUPABASE_URL);
    const init = { method: "POST", body: "x" };

    await supabaseFetch(`${SUPABASE_URL}/rest/v1/x`, init);

    expect(fetchStub).toHaveBeenCalledWith(`${SUPABASE_URL}/rest/v1/x`, init);
  });
});

// proposal の S-8（design D4）。更新の要求が 429 で返ったら、期限まで
// grant_type=refresh_token の要求をネットワークに出さずに 503 を返す。
describe("createSupabaseFetch: 429 の後に更新の要求を送らない期限", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  async function hitRateLimit(headers: Record<string, string> = {}) {
    const supabaseFetch = createSupabaseFetch(SUPABASE_URL);
    fetchStub.mockResolvedValueOnce(rateLimited(headers));
    await supabaseFetch(REFRESH_URL, { method: "POST" });
    fetchStub.mockClear();
    fetchStub.mockResolvedValue(new Response("{}"));
    return supabaseFetch;
  }

  it.each([
    ["Retry-After なしは 30 秒", {}, 29_000, 31_000],
    ["Retry-After: 90 は 90 秒", { "retry-after": "90" }, 89_000, 91_000],
    [
      "Retry-After: 600 は上限の 120 秒",
      { "retry-after": "600" },
      119_000,
      121_000,
    ],
    ["Retry-After: 5 は下限の 30 秒", { "retry-after": "5" }, 29_000, 31_000],
    [
      "読めない Retry-After は 30 秒",
      { "retry-after": "soon" },
      29_000,
      31_000,
    ],
  ])("%s", async (_label, headers, insideMs, outsideMs) => {
    const supabaseFetch = await hitRateLimit(headers);

    vi.advanceTimersByTime(insideMs);
    const inside = await supabaseFetch(REFRESH_URL, { method: "POST" });
    expect(inside.status).toBe(503);
    expect(inside.statusText).toContain("429");
    expect(fetchStub).not.toHaveBeenCalled();

    vi.advanceTimersByTime(outsideMs - insideMs);
    const outside = await supabaseFetch(REFRESH_URL, { method: "POST" });
    expect(outside.status).toBe(200);
    expect(fetchStub).toHaveBeenCalledTimes(1);

    expect(warnSpy).toHaveBeenCalledTimes(1);
  });

  it("期限は別に作ったラッパーにも効く（モジュールで 1 つ）", async () => {
    await hitRateLimit();

    const another = createSupabaseFetch(SUPABASE_URL);
    const res = await another(REFRESH_URL, { method: "POST" });

    expect(res.status).toBe(503);
    expect(fetchStub).not.toHaveBeenCalled();
  });

  it.each([
    ["JWKS", `${SUPABASE_URL}/auth/v1/.well-known/jwks.json`],
    ["/user", `${SUPABASE_URL}/auth/v1/user`],
    ["PKCE の交換", `${SUPABASE_URL}/auth/v1/token?grant_type=pkce`],
    ["ログアウト", `${SUPABASE_URL}/auth/v1/logout?scope=global`],
  ])("期限内でも %s の要求は送る", async (_label, url) => {
    const supabaseFetch = await hitRateLimit();

    const res = await supabaseFetch(url);

    expect(res.status).toBe(200);
    expect(fetchStub).toHaveBeenCalledTimes(1);
  });

  it("更新以外の要求の 429 では期限を記録しない", async () => {
    const supabaseFetch = createSupabaseFetch(SUPABASE_URL);
    fetchStub.mockResolvedValueOnce(rateLimited());
    await supabaseFetch(`${SUPABASE_URL}/auth/v1/.well-known/jwks.json`);
    fetchStub.mockResolvedValue(new Response("{}"));

    const res = await supabaseFetch(REFRESH_URL, { method: "POST" });

    expect(res.status).toBe(200);
    expect(fetchStub).toHaveBeenCalledTimes(2);
  });
});

// proposal の S-9 (a)（design D5 のラッパー側）。middleware が判定を打ち切った後は、
// そのリクエストから Supabase Auth に要求を出さない。
describe("createSupabaseFetch: AbortSignal", () => {
  // signal が中断されている、または中断されたら AbortError で reject し、
  // そうでなければ 200 を返すスタブ。resolveNow が false なら応答を返さず待つ。
  function abortableStub(resolveNow: boolean) {
    return (_input: unknown, init?: RequestInit) =>
      new Promise<Response>((resolve, reject) => {
        const abort = () => reject(new DOMException("aborted", "AbortError"));
        if (init?.signal?.aborted) return abort();
        init?.signal?.addEventListener("abort", abort);
        if (resolveNow) resolve(new Response("{}"));
      });
  }

  it("中断前は Auth の要求を送り、送信中に中断すると要求も中断される", async () => {
    fetchStub.mockImplementation(abortableStub(false));
    const controller = new AbortController();
    const supabaseFetch = createSupabaseFetch(SUPABASE_URL, controller.signal);

    const pending = supabaseFetch(REFRESH_URL, { method: "POST" });
    controller.abort();

    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(fetchStub).toHaveBeenCalledTimes(1);
  });

  it("中断後は Auth の要求を送らずに 503 を返す", async () => {
    const controller = new AbortController();
    const supabaseFetch = createSupabaseFetch(SUPABASE_URL, controller.signal);
    controller.abort();

    const res = await supabaseFetch(
      `${SUPABASE_URL}/auth/v1/.well-known/jwks.json`,
    );

    expect(res.status).toBe(503);
    expect(fetchStub).not.toHaveBeenCalled();
  });

  it("Auth 以外の要求は中断の影響を受けない", async () => {
    fetchStub.mockImplementation(abortableStub(true));
    const controller = new AbortController();
    const supabaseFetch = createSupabaseFetch(SUPABASE_URL, controller.signal);
    controller.abort();

    const rest = await supabaseFetch(`${SUPABASE_URL}/rest/v1/stock_items`);
    const storage = await supabaseFetch(`${SUPABASE_URL}/storage/v1/object/x`);

    expect(rest.status).toBe(200);
    expect(storage.status).toBe(200);
  });
});
