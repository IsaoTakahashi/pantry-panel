import * as fc from "fast-check";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  anyErrorArb,
  errorArbs,
  type LabeledError,
} from "@/test-utils/authErrorArbitraries";
import { classifySessionResult } from "./sessionOutcome";

// classify-session-pbt: classifySessionResult のプロパティベーステスト。
// 例ベースのテストは middleware.test.ts に残す。
// テスト設計は openspec/changes/classify-session-pbt/proposal.md の S-1〜S-4
// （P-1〜P-6。1 つの観点に 1 つの it と 1 つの fc.assert）。
//
// 期待値はエラーの生成器が付けるラベルだけから求める（auth-js の判定関数や
// instanceof は使わない）。fc.assert は await する（fast-check v5 は失敗時に
// reject された Promise を返す）。

const OUTCOMES = ["authenticated", "unauthenticated", "undetermined"];

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("classifySessionResult のプロパティ", () => {
  it("P-1 全域性: どんな入力でも例外を投げず、3 つのどれかを返す", async () => {
    await fc.assert(
      fc.property(fc.boolean(), anyErrorArb, (hasSession, error) => {
        const outcome = classifySessionResult(hasSession, error.value);
        expect(OUTCOMES).toContain(outcome);
      }),
      // 文字列にできない値（hasSession=false）は 100 件では出ないことがあるため増やす
      { numRuns: 1000 },
    );
  });

  it("P-2 認証済み: session があれば、エラーが何でも authenticated", async () => {
    await fc.assert(
      fc.property(anyErrorArb, (error) => {
        expect(classifySessionResult(true, error.value)).toBe("authenticated");
      }),
    );
  });

  it("P-3 fail open: session がなく一時的なエラーなら undetermined", async () => {
    await fc.assert(
      fc.property(errorArbs.transient, (error) => {
        expect(classifySessionResult(false, error.value)).toBe("undetermined");
      }),
    );
  });

  it("P-4 エラーなし: session がなくエラーが null / undefined なら unauthenticated", async () => {
    await fc.assert(
      fc.property(errorArbs.none, (error) => {
        expect(classifySessionResult(false, error.value)).toBe(
          "unauthenticated",
        );
      }),
    );
  });

  it("P-5 確定的なエラー: session がなく確定的なエラーなら unauthenticated", async () => {
    await fc.assert(
      fc.property(errorArbs.definitive, (error) => {
        expect(classifySessionResult(false, error.value)).toBe(
          "unauthenticated",
        );
      }),
    );
  });

  it("P-6 別のコピーの auth-js: 印と名前が一致するプレーンオブジェクトも undetermined", async () => {
    await fc.assert(
      fc.property(errorArbs.foreignAuth, (error) => {
        expect(classifySessionResult(false, error.value)).toBe("undetermined");
      }),
    );
  });
});

// ---------------------------------------------------------------------------
// 分布確認（proposal.md の分布確認表）。分類は生成器が付けたラベル・種類・
// status で判定し、実装の出力や判定関数では判定しない。
// 件数は seed を変えた 30 回実行の最小（500 件中）を各行に記す。
// seed 1〜30 の 30 回実行の最小件数（500 件中）:
//   P-1: ラベル×hasSession の 10 通りは 28 以上、文字列にできない値（hasSession=false）9
//   P-2: transient 64、definitive 139、foreignAuth 72、none 72
//   P-3: retryable 220、discarded 234、status 0 は 5、409 は 234
//   P-4: null 220、undefined 234
//   P-5: 429 は 25、5xx 24、4xx(429 以外) 45、包んだ一時的エラー 11 と 13、
//        symbol 38、nullProto 37、array 17、primitive 13、AuthApiError 以外の 500 は 25
//   P-6: 2 つの名前 220 と 234
// ---------------------------------------------------------------------------

const SEED = 322;
const NUM_RUNS = 500;

type Counter = (error: LabeledError) => boolean;

function countBy(
  errors: LabeledError[],
  counters: Record<string, Counter>,
): Record<string, number> {
  return Object.fromEntries(
    Object.entries(counters).map(([name, test]) => [
      name,
      errors.filter(test).length,
    ]),
  );
}

function expectAllPositive(counts: Record<string, number>) {
  for (const [name, count] of Object.entries(counts)) {
    expect(count, name).toBeGreaterThan(0);
  }
}

async function sampleErrors(
  arb: fc.Arbitrary<LabeledError>,
): Promise<LabeledError[]> {
  return fc.sample(arb, { numRuns: NUM_RUNS, seed: SEED });
}

describe("classifySessionResult の生成器の分布", () => {
  it("P-1: ラベルごと、hasSession の true / false、文字列にできない値", async () => {
    const samples = await fc.sample(fc.tuple(fc.boolean(), anyErrorArb), {
      numRuns: NUM_RUNS,
      seed: SEED,
    });
    const counts: Record<string, number> = {};
    for (const label of [
      "none",
      "transient",
      "definitive",
      "foreignAuth",
      "lookalike",
    ]) {
      for (const hasSession of [true, false]) {
        counts[`${label}/${hasSession}`] = samples.filter(
          ([h, e]) => e.label === label && h === hasSession,
        ).length;
      }
    }
    // テンプレートリテラルに入れると例外になる値で、hasSession が false のもの
    counts["unstringifiable/false"] = samples.filter(
      ([h, e]) => !h && (e.kind === "symbol" || e.kind === "nullProto"),
    ).length;
    expectAllPositive(counts);
  });

  it("P-2: session があり、エラーが transient / definitive / foreignAuth / none", async () => {
    const errors = await sampleErrors(anyErrorArb);
    expectAllPositive(
      countBy(errors, {
        transient: (e) => e.label === "transient",
        definitive: (e) => e.label === "definitive",
        foreignAuth: (e) => e.label === "foreignAuth",
        none: (e) => e.label === "none",
      }),
    );
  });

  it("P-3: 2 種類の一時的エラー、status が 5xx でないもの", async () => {
    const errors = await sampleErrors(errorArbs.transient);
    expectAllPositive(
      countBy(errors, {
        retryable: (e) => e.kind === "retryable",
        discarded: (e) => e.kind === "discarded",
        retryableStatus0: (e) => e.kind === "retryable" && e.status === 0,
        discarded409: (e) => e.kind === "discarded" && e.status === 409,
      }),
    );
  });

  it("P-4: エラーなしの 2 種", async () => {
    const errors = await sampleErrors(errorArbs.none);
    expectAllPositive(
      countBy(errors, {
        null: (e) => e.value === null,
        undefined: (e) => e.value === undefined,
      }),
    );
  });

  it("P-5: 確定的な AuthApiError、包んだ一時的エラー、Error でない値、5xx の auth-js エラー", async () => {
    const errors = await sampleErrors(errorArbs.definitive);
    expectAllPositive(
      countBy(errors, {
        api429: (e) => e.kind === "apiError" && e.status === 429,
        api5xx: (e) =>
          e.kind === "apiError" && e.status !== null && e.status >= 500,
        api4xxNot429: (e) =>
          e.kind === "apiError" &&
          e.status !== null &&
          e.status >= 400 &&
          e.status < 500 &&
          e.status !== 429,
        unknownWrappingTransient: (e) =>
          e.kind === "unknownErrorWrappingTransient",
        errorWithTransientCause: (e) => e.kind === "errorWithTransientCause",
        symbol: (e) => e.kind === "symbol",
        nullProto: (e) => e.kind === "nullProto",
        array: (e) => e.kind === "array",
        primitive: (e) => e.kind === "primitive",
        nonApi500: (e) =>
          e.status === 500 &&
          (e.kind === "authSubclass" ||
            e.kind === "authError" ||
            e.kind === "customAuthError"),
      }),
    );
  });

  it("P-6: 2 つの名前", async () => {
    const errors = await sampleErrors(errorArbs.foreignAuth);
    expectAllPositive(
      countBy(errors, {
        retryableName: (e) => e.kind === "foreignRetryable",
        discardedName: (e) => e.kind === "foreignDiscarded",
      }),
    );
  });
});
