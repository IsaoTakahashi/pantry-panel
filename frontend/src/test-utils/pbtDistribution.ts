// classify-session-pbt: 生成器の分布確認（fc.sample で数えて expect する）の共通部品。
import * as fc from "fast-check";
import { expect } from "vitest";

export const SEED = 322;
export const NUM_RUNS = 500;

export function sampleWithSeed<T>(arb: fc.Arbitrary<T>): Promise<T[]> {
  return fc.sample(arb, { numRuns: NUM_RUNS, seed: SEED });
}

export function expectAllPositive(counts: Record<string, number>) {
  for (const [name, count] of Object.entries(counts)) {
    expect(count, name).toBeGreaterThan(0);
  }
}
