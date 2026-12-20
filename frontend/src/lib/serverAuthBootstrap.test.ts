import { stringToBase64URL } from "@supabase/ssr";
import type { Session } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildSessionCookies } from "@/lib/sessionCookie";

const SUPABASE_URL = "https://abcdefghijklmnop.supabase.co";
const ACTIVE_GROUP_COOKIE = "pantry-panel-active-group";

const mockHeadersGet = vi.fn();
const mockCookiesGet = vi.fn();

vi.mock("next/headers", () => ({
  headers: () => Promise.resolve({ get: mockHeadersGet }),
  cookies: () => Promise.resolve({ get: mockCookiesGet }),
}));

function jwtWithPayload(payload: unknown): string {
  return `h.${stringToBase64URL(JSON.stringify(payload))}.s`;
}

const nowSec = () => Math.floor(Date.now() / 1000);

function setCookies(entries: Record<string, string>) {
  mockCookiesGet.mockImplementation((name: string) =>
    name in entries ? { value: entries[name] } : undefined,
  );
}

function sessionCookieEntries(
  accessToken: string,
  extra: Record<string, unknown> = {},
): Record<string, string> {
  const session = { access_token: accessToken, ...extra } as unknown as Session;
  return Object.fromEntries(
    buildSessionCookies(SUPABASE_URL, session).map((c) => [c.name, c.value]),
  );
}

async function bootstrap() {
  const { getServerAuthBootstrap } = await import("./serverAuthBootstrap");
  return getServerAuthBootstrap();
}

describe("getServerAuthBootstrap", () => {
  beforeEach(() => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = SUPABASE_URL;
    mockHeadersGet.mockReturnValue(null);
    setCookies({});
  });

  afterEach(() => {
    vi.clearAllMocks();
    vi.useRealTimers();
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
  });

  describe("initialAuthenticated: セッション cookie の期限内のアクセストークンで決まる", () => {
    it("期限内の cookie（分割なし）なら true", async () => {
      setCookies(
        sessionCookieEntries(jwtWithPayload({ exp: nowSec() + 3600 })),
      );

      expect((await bootstrap()).initialAuthenticated).toBe(true);
    });

    it("期限内の cookie が複数の chunk に分かれていても true", async () => {
      const entries = sessionCookieEntries(
        jwtWithPayload({ exp: nowSec() + 3600 }),
        { padding: "x".repeat(8000) },
      );
      expect(Object.keys(entries).every((k) => /\.\d+$/.test(k))).toBe(true);
      expect(Object.keys(entries).length).toBeGreaterThan(1);
      setCookies(entries);

      expect((await bootstrap()).initialAuthenticated).toBe(true);
    });

    it("exp が過去なら false", async () => {
      setCookies(sessionCookieEntries(jwtWithPayload({ exp: nowSec() - 10 })));

      expect((await bootstrap()).initialAuthenticated).toBe(false);
    });

    it("exp が現在時刻ちょうどなら false（期限切れ側）", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
      setCookies(sessionCookieEntries(jwtWithPayload({ exp: nowSec() })));

      expect((await bootstrap()).initialAuthenticated).toBe(false);
    });

    it.each([
      [
        "cookie の値が JSON として読めない",
        { "sb-abcdefghijklmnop-auth-token": "not-json" },
      ],
      [
        "base64- の中身が壊れている",
        { "sb-abcdefghijklmnop-auth-token": "base64-!!!" },
      ],
      ["アクセストークンの payload が読めない", sessionCookieEntries("tok")],
      [
        "アクセストークンに exp が無い",
        sessionCookieEntries(jwtWithPayload({ sub: "u" })),
      ],
      ["セッション cookie が無い", {}],
      [
        "別プロジェクトの cookie だけがある",
        {
          "sb-other-auth-token": Object.values(
            sessionCookieEntries(jwtWithPayload({ exp: nowSec() + 3600 })),
          )[0],
        },
      ],
    ])("%s なら false で、例外を投げない", async (_label, entries) => {
      setCookies(entries);

      expect((await bootstrap()).initialAuthenticated).toBe(false);
    });

    it("NEXT_PUBLIC_SUPABASE_URL が未設定なら false", async () => {
      delete process.env.NEXT_PUBLIC_SUPABASE_URL;
      setCookies(
        sessionCookieEntries(jwtWithPayload({ exp: nowSec() + 3600 })),
      );

      expect((await bootstrap()).initialAuthenticated).toBe(false);
    });

    it("x-pp-authenticated: 1 を送っても、cookie が無ければ false（偽装したヘッダーは判定に影響しない）", async () => {
      mockHeadersGet.mockImplementation((name: string) =>
        name === "x-pp-authenticated" ? "1" : null,
      );
      setCookies({});

      expect((await bootstrap()).initialAuthenticated).toBe(false);
    });

    it("x-pp-authenticated: 1 を送っても、期限切れの cookie なら false", async () => {
      mockHeadersGet.mockReturnValue("1");
      setCookies(sessionCookieEntries(jwtWithPayload({ exp: nowSec() - 10 })));

      expect((await bootstrap()).initialAuthenticated).toBe(false);
    });
  });

  it("initialGroupId は active-group cookie から読む", async () => {
    setCookies({ [ACTIVE_GROUP_COOKIE]: "group-42" });

    expect((await bootstrap()).initialGroupId).toBe("group-42");
  });

  it("active-group cookie が無ければ initialGroupId は undefined", async () => {
    expect((await bootstrap()).initialGroupId).toBeUndefined();
  });
});
