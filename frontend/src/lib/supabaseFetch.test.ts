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
