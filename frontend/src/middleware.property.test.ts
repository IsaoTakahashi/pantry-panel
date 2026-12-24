import type { CookieOptions } from "@supabase/ssr";
import * as fc from "fast-check";
import { NextRequest, type NextResponse } from "next/server";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  claimsErrorArb,
  errorArbs,
  type LabeledError,
} from "@/test-utils/authErrorArbitraries";

// classify-session-pbt: middleware 全体のプロパティベーステスト（M-1〜M-6）。
// 例ベースのテストは middleware.test.ts に残す。
// テスト設計は openspec/changes/classify-session-pbt/proposal.md の S-1・S-2・S-5・S-6。
//
// getClaims の結果は「期待する判定」ごとに別の生成器で作る（判定の期待値を
// 実装から求めない）。期待する Set-Cookie も、パス・cookie のラベルと
// setAll の書き込みから求め、AUTH_TOKEN_COOKIE_PATTERN や matchesPath は使わない。
// fc.assert は await する（fast-check v5 は失敗時に reject された Promise を返す）。

type CapturedCookieMethods = {
  setAll?: (
    cookiesToSet: { name: string; value: string; options: CookieOptions }[],
    headers: Record<string, string>,
  ) => void;
};

let capturedCookieMethods: CapturedCookieMethods | null = null;
const getClaimsMock = vi.fn();
vi.mock("@supabase/ssr", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@supabase/ssr")>();
  return {
    ...actual,
    createServerClient: (
      _url: string,
      _key: string,
      options: { cookies: CapturedCookieMethods },
    ) => {
      capturedCookieMethods = options.cookies;
      return { auth: { getClaims: getClaimsMock } };
    },
  };
});

let middleware: (request: NextRequest) => Promise<NextResponse>;

beforeAll(async () => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key";
  ({ middleware } = await import("./middleware"));
});

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});

// ---------------------------------------------------------------------------
// 生成器
// ---------------------------------------------------------------------------

type PathKind = "protected" | "unprotected" | "excluded";
type PathSpec = { kind: PathKind; path: string };

const p = (kind: PathKind) => (path: string) => ({ kind, path });
const PROTECTED_PATHS: PathSpec[] = [
  "/",
  "/?x=1",
  "/invite",
  "/invite/",
  "/invite/abc",
  "/invite?next=/login",
  "/no-group",
  "/no-group/a/b",
].map(p("protected"));
const UNPROTECTED_PATHS: PathSpec[] = [
  "/invitex",
  "/no-groupx",
  "/invite-a",
  "/Invite",
  "/loginx",
  "/auth/callbackx",
  "/stock-items/a",
  "/foo",
  "/foo?x=/invite",
].map(p("unprotected"));
const EXCLUDED_PATHS: PathSpec[] = [
  "/login",
  "/login/x",
  "/join",
  "/join/abc",
  "/auth/callback",
  "/auth/clear-session",
].map(p("excluded"));

const protectedPathArb = fc.constantFrom(...PROTECTED_PATHS);
const unprotectedPathArb = fc.constantFrom(...UNPROTECTED_PATHS);
const excludedPathArb = fc.constantFrom(...EXCLUDED_PATHS);

type CookieSpec = {
  name: string;
  label: "auth" | "other";
  // auth: 接尾辞（"" / ".0" / ".1" / ".2"）、other: テンプレート名
  template: string;
  ref: string | null;
};

const REF_CHARS = [..."abcdefghijklmnopqrstuvwxyz0123456789-"];
const refArb = fc.string({
  unit: fc.constantFrom(...REF_CHARS),
  minLength: 1,
  maxLength: 12,
});
const VALUE_CHARS = [
  ..."abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_.",
];
const valueArb = fc.string({
  unit: fc.constantFrom(...VALUE_CHARS),
  minLength: 1,
  maxLength: 8,
});

const SUFFIXES = ["", ".0", ".1", ".2"];

function authCookies(ref: string): CookieSpec[] {
  return SUFFIXES.map((suffix) => ({
    name: `sb-${ref}-auth-token${suffix}`,
    label: "auth",
    template: suffix,
    ref,
  }));
}

function otherCookies(ref: string): CookieSpec[] {
  const other = (name: string, template: string, r: string | null) => ({
    name,
    label: "other" as const,
    template,
    ref: r,
  });
  return [
    other(`sb-${ref}-auth-token-code-verifier`, "code-verifier", ref),
    other(`sb-${ref}-auth-tokenx`, "tokenx", ref),
    other(`sb-${ref}-auth-token.x`, "dotx", ref),
  ];
}

const FIXED_OTHER_COOKIES: CookieSpec[] = [
  { name: "theme", label: "other", template: "theme", ref: null },
  {
    name: "sb-access-token",
    label: "other",
    template: "sb-access-token",
    ref: null,
  },
  {
    name: "sb--auth-token",
    label: "other",
    template: "sb--auth-token",
    ref: null,
  },
];

type Write = { cookie: CookieSpec; live: boolean; value: string };

type Scenario = {
  requestCookies: CookieSpec[];
  setAllCalls: Write[][];
};

// request の cookie（0〜6 個）と setAll の書き込み（0〜2 回、各 0〜3 個）。
// ref は 2 種類を request に混ぜ、request にない ref の auth cookie も
// setAll の書き込み先に含める。
const scenarioArb: fc.Arbitrary<Scenario> = fc
  .tuple(refArb, refArb, refArb)
  .chain(([ref1, ref2, absentRef]) => {
    const requestPool = [
      ...authCookies(ref1),
      ...authCookies(ref2),
      ...otherCookies(ref1),
      ...otherCookies(ref2),
      ...FIXED_OTHER_COOKIES,
    ];
    const writePool = [...requestPool, ...authCookies(absentRef)];
    const writeArb: fc.Arbitrary<Write> = fc
      .tuple(fc.constantFrom(...writePool), fc.boolean(), valueArb)
      .map(([cookie, live, value]) => ({
        cookie,
        live,
        value: live ? value : "",
      }));
    return fc.record({
      requestCookies: fc.uniqueArray(fc.constantFrom(...requestPool), {
        selector: (c) => c.name,
        maxLength: 6,
      }),
      setAllCalls: fc.array(fc.array(writeArb, { maxLength: 3 }), {
        maxLength: 2,
      }),
    });
  });

type ClaimsResult =
  | { mode: "resolve"; hasData: boolean; error: LabeledError }
  | { mode: "throw"; thrown: unknown; thrownKind: string };

const resolveWith = (
  hasData: boolean,
  errorArb: fc.Arbitrary<LabeledError>,
): fc.Arbitrary<ClaimsResult> =>
  errorArb.map((error) => ({ mode: "resolve", hasData, error }));

const throwArb: fc.Arbitrary<ClaimsResult> = fc.oneof(
  fc.string({ maxLength: 8 }).map((m) => ({
    mode: "throw" as const,
    thrown: new Error(m),
    thrownKind: "error",
  })),
  errorArbs.transient.map((e) => ({
    mode: "throw" as const,
    thrown: e.value,
    thrownKind: "transient",
  })),
  fc.constantFrom("boom", undefined, Symbol("thrown")).map((v) => ({
    mode: "throw" as const,
    thrown: v,
    thrownKind: "nonError",
  })),
);

// 期待する判定ごとの getClaims の結果。
// authenticated: data あり、エラーは任意（none・transient・definitive）
const authenticatedArb = resolveWith(true, claimsErrorArb);
// unauthenticated: data が null で、エラーが none か definitive
const unauthenticatedArb = resolveWith(
  false,
  fc.oneof(errorArbs.none, errorArbs.definitive),
);
// undetermined: data が null で transient を resolve、または throw
const undeterminedArb = fc.oneof(
  resolveWith(false, errorArbs.transient),
  throwArb,
);

const anyResultArb = fc.oneof(
  authenticatedArb,
  unauthenticatedArb,
  undeterminedArb,
);

// ---------------------------------------------------------------------------
// 実行と期待値
// ---------------------------------------------------------------------------

const CACHE_HEADERS = {
  "Cache-Control": "private, no-cache, no-store, must-revalidate, max-age=0",
};

async function run(path: string, scenario: Scenario, result: ClaimsResult) {
  getClaimsMock.mockReset();
  getClaimsMock.mockImplementation(async () => {
    for (const call of scenario.setAllCalls) {
      capturedCookieMethods?.setAll?.(
        call.map((w) => ({
          name: w.cookie.name,
          value: w.value,
          options: w.live ? { path: "/" } : { path: "/", maxAge: 0 },
        })),
        CACHE_HEADERS,
      );
    }
    if (result.mode === "throw") throw result.thrown;
    return {
      data: result.hasData ? { claims: { sub: "user-1" } } : null,
      error: result.error.value,
    };
  });
  const init = scenario.requestCookies.length
    ? {
        headers: {
          cookie: scenario.requestCookies
            .map((c, i) => `${c.name}=v${i}`)
            .join("; "),
        },
      }
    : undefined;
  const request = new NextRequest(new URL(path, "https://example.com"), init);
  const res = await middleware(request);
  return { res, claimsCalls: getClaimsMock.mock.calls.length };
}

type Written = { value: string; maxAge: number | undefined };

// 名前ごとに setAll で最後に書いた値（pendingCookies の後勝ち）。
function lastWrites(scenario: Scenario): Map<string, Written> {
  const map = new Map<string, Written>();
  for (const call of scenario.setAllCalls) {
    for (const w of call) {
      map.set(w.cookie.name, {
        value: w.value,
        maxAge: w.live ? undefined : 0,
      });
    }
  }
  return map;
}

// 失効させるべき名前: request にあった auth の名前 ∪ setAll で書いた auth の名前
function namesToExpire(scenario: Scenario): Set<string> {
  const names = new Set<string>();
  for (const c of scenario.requestCookies) {
    if (c.label === "auth") names.add(c.name);
  }
  for (const call of scenario.setAllCalls) {
    for (const w of call) {
      if (w.cookie.label === "auth") names.add(w.cookie.name);
    }
  }
  return names;
}

function expectedCookies(
  scenario: Scenario,
  redirected: boolean,
): Map<string, Written> {
  const expected = lastWrites(scenario);
  if (redirected) {
    for (const name of namesToExpire(scenario)) {
      expected.set(name, { value: "", maxAge: 0 });
    }
  }
  return expected;
}

function actualCookies(res: NextResponse): Map<string, Written> {
  const map = new Map<string, Written>();
  for (const c of res.cookies.getAll()) {
    map.set(c.name, { value: c.value, maxAge: c.maxAge });
  }
  return map;
}

function sortedEntries(m: Map<string, Written>) {
  return [...m.entries()].sort(([a], [b]) => (a < b ? -1 : 1));
}

function expectPassThrough(res: NextResponse, scenario: Scenario) {
  expect(res.status).toBe(200);
  expect(res.headers.get("location")).toBeNull();
  expect(sortedEntries(actualCookies(res))).toEqual(
    sortedEntries(expectedCookies(scenario, false)),
  );
}

// ---------------------------------------------------------------------------
// プロパティ
// ---------------------------------------------------------------------------

// 失効の順序の誤りが見えるのは、setAll が request にある認証 cookie に最後に生きた値を
// 書いた入力（500 件中の最小は 12）だけなので、既定の 100 では見逃しうる。
const PROPERTY_RUNS = 500;

describe("middleware のプロパティ", () => {
  it("M-1 fail open: 判定不能（transient を resolve、または throw）なら、保護ルートでも redirect しない", async () => {
    await fc.assert(
      fc.asyncProperty(
        protectedPathArb,
        scenarioArb,
        undeterminedArb,
        async (path, scenario, result) => {
          const { res } = await run(path.path, scenario, result);
          expectPassThrough(res, scenario);
        },
      ),
      { numRuns: PROPERTY_RUNS },
    );
  });

  it("M-2 認証済み: data があれば、エラーが何でも保護ルートで redirect しない", async () => {
    await fc.assert(
      fc.asyncProperty(
        protectedPathArb,
        scenarioArb,
        authenticatedArb,
        async (path, scenario, result) => {
          const { res } = await run(path.path, scenario, result);
          expectPassThrough(res, scenario);
        },
      ),
      { numRuns: PROPERTY_RUNS },
    );
  });

  it("M-3 失効と redirect: 保護ルートで未認証なら 307 で /login へ、失効させるべき認証 cookie はすべて空・maxAge 0", async () => {
    await fc.assert(
      fc.asyncProperty(
        protectedPathArb,
        scenarioArb,
        unauthenticatedArb,
        async (path, scenario, result) => {
          const { res } = await run(path.path, scenario, result);
          expect(res.status).toBe(307);
          expect(res.headers.get("location")).toBe("https://example.com/login");
          const actual = actualCookies(res);
          for (const name of namesToExpire(scenario)) {
            expect(actual.get(name), name).toEqual({ value: "", maxAge: 0 });
          }
        },
      ),
      { numRuns: PROPERTY_RUNS },
    );
  });

  it("M-4 認証以外の cookie: 消さず、setAll で書いた値は最後の値のまま引き継ぐ", async () => {
    await fc.assert(
      fc.asyncProperty(
        protectedPathArb,
        scenarioArb,
        unauthenticatedArb,
        async (path, scenario, result) => {
          const { res } = await run(path.path, scenario, result);
          const actual = actualCookies(res);
          const written = lastWrites(scenario);
          const otherNames = new Set<string>();
          for (const c of scenario.requestCookies) {
            if (c.label === "other") otherNames.add(c.name);
          }
          for (const call of scenario.setAllCalls) {
            for (const w of call) {
              if (w.cookie.label === "other") otherNames.add(w.cookie.name);
            }
          }
          for (const name of otherNames) {
            expect(actual.get(name), name).toEqual(written.get(name));
          }
        },
      ),
      { numRuns: PROPERTY_RUNS },
    );
  });

  it("M-5 保護ルート以外: 未認証でも redirect せず、認証 cookie を失効させない", async () => {
    await fc.assert(
      fc.asyncProperty(
        unprotectedPathArb,
        scenarioArb,
        unauthenticatedArb,
        async (path, scenario, result) => {
          const { res } = await run(path.path, scenario, result);
          expectPassThrough(res, scenario);
        },
      ),
      { numRuns: PROPERTY_RUNS },
    );
  });

  it("M-6 除外パス: getClaims を呼ばず、redirect も Set-Cookie もない", async () => {
    await fc.assert(
      fc.asyncProperty(
        excludedPathArb,
        scenarioArb,
        anyResultArb,
        async (path, scenario, result) => {
          const { res, claimsCalls } = await run(path.path, scenario, result);
          expect(claimsCalls).toBe(0);
          expect(res.status).toBe(200);
          expect(res.headers.get("location")).toBeNull();
          expect(res.cookies.getAll()).toEqual([]);
        },
      ),
      { numRuns: PROPERTY_RUNS },
    );
  });
});

// ---------------------------------------------------------------------------
// 分布確認（proposal.md の分布確認表）。分類は生成器が付けたラベル・種類・
// status で判定し、実装の出力や判定関数では判定しない。
// 件数は seed を変えた 30 回実行の最小（500 件中）を各行に記す。
// seed 1〜30 の 30 回実行の最小件数（500 件中）:
//   M-1: retryable 110、discarded 107、throw 232、request の認証 cookie が未書き込み 318
//   M-2: definitive 150、transient 150
//   M-3: パスの種類 45 以上、エラー null 110・undefined 107・AuthApiError 49（うち 429 は 12）・
//        それ以外の definitive 168、チャンク 128、ref 2 種 130、
//        生きた値の書き込み（request にある auth 名 12、ない auth 名 111）
//   M-4: 消してはいけない cookie は各テンプレート 61 以上、setAll で書いた other 96、
//        2 回の呼び出しで別の値 5
//   M-5: 紛らわしいパス 6 種は各 24 以上
//   M-6: 除外パス 6 種は各 61 以上
// ---------------------------------------------------------------------------

const SEED = 322;
const NUM_RUNS = 500;

function sample<T>(arb: fc.Arbitrary<T>): Promise<T[]> {
  return fc.sample(arb, { numRuns: NUM_RUNS, seed: SEED });
}

function expectAllPositive(counts: Record<string, number>) {
  for (const [name, count] of Object.entries(counts)) {
    expect(count, name).toBeGreaterThan(0);
  }
}

function count<T>(items: T[], test: (item: T) => boolean): number {
  return items.filter(test).length;
}

const writtenNames = (s: Scenario) =>
  new Set(s.setAllCalls.flat().map((w) => w.cookie.name));
const requestHas = (s: Scenario, name: string) =>
  s.requestCookies.some((c) => c.name === name);

// 名前ごとの最後の書き込みが生きた値のもの
function lastLiveWrites(s: Scenario): Write[] {
  const last = new Map<string, Write>();
  for (const w of s.setAllCalls.flat()) last.set(w.cookie.name, w);
  return [...last.values()].filter((w) => w.live);
}

const requestAuthUnwritten = (s: Scenario) =>
  s.requestCookies.some(
    (c) => c.label === "auth" && !writtenNames(s).has(c.name),
  );

describe("middleware の生成器の分布", () => {
  it("M-1: 判定不能の 3 経路（保護ルート）、失効されうる状況", async () => {
    const items = await sample(
      fc.tuple(protectedPathArb, scenarioArb, undeterminedArb),
    );
    expectAllPositive({
      retryableResolve: count(
        items,
        ([, , r]) => r.mode === "resolve" && r.error.kind === "retryable",
      ),
      discardedResolve: count(
        items,
        ([, , r]) => r.mode === "resolve" && r.error.kind === "discarded",
      ),
      throw: count(items, ([, , r]) => r.mode === "throw"),
      authUnwritten: count(items, ([, s]) => requestAuthUnwritten(s)),
    });
  });

  it("M-2: エラー付きの claims、失効されうる状況", async () => {
    const items = await sample(
      fc.tuple(protectedPathArb, scenarioArb, authenticatedArb),
    );
    expectAllPositive({
      definitiveError: count(
        items,
        ([, , r]) => r.mode === "resolve" && r.error.label === "definitive",
      ),
      transientError: count(
        items,
        ([, , r]) => r.mode === "resolve" && r.error.label === "transient",
      ),
      authUnwritten: count(items, ([, s]) => requestAuthUnwritten(s)),
    });
  });

  it("M-3: パスの種類、未認証の理由、書いていない認証 cookie、チャンク、順序の誤り", async () => {
    const items = await sample(
      fc.tuple(protectedPathArb, scenarioArb, unauthenticatedArb),
    );
    const err = (r: ClaimsResult) => (r.mode === "resolve" ? r.error : null);
    const authRefs = (s: Scenario) =>
      new Set(
        s.requestCookies.filter((c) => c.label === "auth").map((c) => c.ref),
      );
    expectAllPositive({
      pathRoot: count(items, ([pa]) => pa.path === "/" || pa.path === "/?x=1"),
      pathRootWithQuery: count(items, ([pa]) => pa.path === "/?x=1"),
      pathInvite: count(items, ([pa]) => pa.path === "/invite"),
      pathNoGroup: count(items, ([pa]) => pa.path === "/no-group"),
      pathSub: count(
        items,
        ([pa]) => pa.path === "/invite/abc" || pa.path === "/no-group/a/b",
      ),
      pathTrailingSlash: count(items, ([pa]) => pa.path === "/invite/"),
      errNull: count(items, ([, , r]) => err(r)?.value === null),
      errUndefined: count(items, ([, , r]) => err(r)?.value === undefined),
      errApi: count(items, ([, , r]) => err(r)?.kind === "apiError"),
      errApi429: count(
        items,
        ([, , r]) => err(r)?.kind === "apiError" && err(r)?.status === 429,
      ),
      errDefinitiveNonApi: count(
        items,
        ([, , r]) =>
          err(r)?.label === "definitive" && err(r)?.kind !== "apiError",
      ),
      authUnwritten: count(items, ([, s]) => requestAuthUnwritten(s)),
      chunked: count(
        items,
        ([, s]) =>
          s.requestCookies.filter(
            (c) => c.label === "auth" && c.template !== "",
          ).length >= 2,
      ),
      twoRefs: count(items, ([, s]) => authRefs(s).size >= 2),
      liveOnPresentAuth: count(items, ([, s]) =>
        lastLiveWrites(s).some(
          (w) => w.cookie.label === "auth" && requestHas(s, w.cookie.name),
        ),
      ),
      liveOnAbsentAuth: count(items, ([, s]) =>
        lastLiveWrites(s).some(
          (w) => w.cookie.label === "auth" && !requestHas(s, w.cookie.name),
        ),
      ),
    });
  });

  it("M-4: 消してはいけない cookie、引き継ぐべき cookie", async () => {
    const items = await sample(
      fc.tuple(protectedPathArb, scenarioArb, unauthenticatedArb),
    );
    const unwrittenOther = (s: Scenario, template: string) =>
      s.requestCookies.some(
        (c) =>
          c.label === "other" &&
          c.template === template &&
          !writtenNames(s).has(c.name),
      );
    const counts: Record<string, number> = {
      liveOtherWritten: count(items, ([, s]) =>
        lastLiveWrites(s).some((w) => w.cookie.label === "other"),
      ),
      // 2 回の呼び出しで同じ名前に別の値を書いたもの
      sameNameTwoValues: count(items, ([, s]) =>
        s.setAllCalls.some((call, i) =>
          call.some((w) =>
            s.setAllCalls
              .slice(i + 1)
              .some((later) =>
                later.some(
                  (x) => x.cookie.name === w.cookie.name && x.value !== w.value,
                ),
              ),
          ),
        ),
      ),
    };
    for (const template of [
      "code-verifier",
      "tokenx",
      "dotx",
      "sb--auth-token",
      "sb-access-token",
      "theme",
    ]) {
      counts[`unwrittenOther:${template}`] = count(items, ([, s]) =>
        unwrittenOther(s, template),
      );
    }
    expectAllPositive(counts);
  });

  it("M-5: 紛らわしいパスのそれぞれで、request に認証 cookie がある", async () => {
    const items = await sample(
      fc.tuple(unprotectedPathArb, scenarioArb, unauthenticatedArb),
    );
    const counts: Record<string, number> = {};
    for (const path of [
      "/invitex",
      "/no-groupx",
      "/invite-a",
      "/Invite",
      "/loginx",
      "/foo?x=/invite",
    ]) {
      counts[path] = count(
        items,
        ([pa, s]) =>
          pa.path === path && s.requestCookies.some((c) => c.label === "auth"),
      );
    }
    expectAllPositive(counts);
  });

  it("M-6: 6 つの除外パスのそれぞれ、配下", async () => {
    const items = await sample(
      fc.tuple(excludedPathArb, scenarioArb, anyResultArb),
    );
    const counts: Record<string, number> = {};
    for (const spec of EXCLUDED_PATHS) {
      counts[spec.path] = count(items, ([pa]) => pa.path === spec.path);
    }
    expectAllPositive(counts);
  });
});
