import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { StockItem } from "@/types/stockItem";
import { type FilterCondition, filterStockItems } from "./filterStockItems";

// filter-stock-items-pbt: filterStockItems のプロパティベーステスト。
// 例ベースのテストは filterStockItems.test.ts に残す。
// テスト設計は openspec/changes/filter-stock-items-pbt/proposal.md の S-1〜S-3。
//
// fc.assert は同期の property でも await する（fast-check v5 は失敗時に例外を
// 投げず reject された Promise を返すので、await しないと it が passed のまま
// 失敗が Unhandled Rejection にしか出ない）。

// ---------------------------------------------------------------------------
// 生成器
// ---------------------------------------------------------------------------

// 商品名・検索文字列の文字。コードポイント単位で扱い、孤立したサロゲートは作らない。
const NON_SPACE_CHARS = [
  "醤",
  "油",
  "a",
  "A",
  "ａ",
  "Ａ",
  "ｶ",
  "ﾞ",
  "ガ",
  "🍶",
] as const;
const HALF_SPACE = " ";
const FULL_SPACE = "\u3000";
const CHARS = [...NON_SPACE_CHARS, HALF_SPACE, FULL_SPACE] as const;

// おかず と おかずの素 は、カテゴリの部分一致の誤りを見つけるための組。
const CATEGORIES = ["調味料", "おかず", "おかずの素", "飲み物"] as const;
const ABSENT_CATEGORY = "缶詰";

function nameArb(maxLength: number) {
  return fc.string({ unit: fc.constantFrom(...CHARS), maxLength });
}

function nonSpaceNameArb(maxLength: number, minLength = 0) {
  return fc.string({
    unit: fc.constantFrom(...NON_SPACE_CHARS),
    minLength,
    maxLength,
  });
}

function makeItem(
  index: number,
  fields: { name: string; wantToBuy: boolean; category: string },
): StockItem {
  const stamp = "2026-01-01T00:00:00Z";
  return {
    id: `item-${index}`,
    imageUrl: null,
    sourceUrl: null,
    createdAt: stamp,
    updatedAt: stamp,
    sortedAt: stamp,
    ...fields,
  };
}

// 期待値の述語。実装（filter を 3 回つなぐ形、truthy 判定、includes）は写さず、
// 名前は slice の比較、カテゴリは null と空文字を明示して書く。
function nameContains(name: string, text: string): boolean {
  for (let i = 0; i + text.length <= name.length; i++) {
    if (name.slice(i, i + text.length) === text) return true;
  }
  return false;
}

function occurrencesOf(name: string, text: string): number[] {
  const found: number[] = [];
  for (let i = 0; i + text.length <= name.length; i++) {
    if (name.slice(i, i + text.length) === text) found.push(i);
  }
  return found;
}

const wantPart = (item: StockItem, c: FilterCondition) =>
  !c.wantToBuyOnly || item.wantToBuy;
const categoryPart = (item: StockItem, c: FilterCondition) =>
  c.category === null || c.category === "" || item.category === c.category;
const namePart = (item: StockItem, c: FilterCondition) =>
  nameContains(item.name, c.searchText);
const matches = (item: StockItem, c: FilterCondition) =>
  wantPart(item, c) && categoryPart(item, c) && namePart(item, c);

// 入力での添字が狭義単調増加（= 入力の部分列で、各要素は入力の要素そのもの）。
function isSubsequence(sub: StockItem[], full: StockItem[]): boolean {
  let last = -1;
  for (const item of sub) {
    const index = full.indexOf(item);
    if (index <= last) return false;
    last = index;
  }
  return true;
}

function expectSameElements(actual: StockItem[], expected: StockItem[]) {
  expect(actual).toHaveLength(expected.length);
  actual.forEach((item, i) => {
    expect(item).toBe(expected[i]);
  });
}

type Label = "embedded" | "disjoint";

interface Scenario {
  items: StockItem[];
  condition: FilterCondition;
  // 名前を検索文字列から決めた商品（includes を使わずに含む／含まないが分かる）
  labels: Map<StockItem, Label>;
}

const rawItemArb = fc.record({
  name: nameArb(6),
  wantToBuy: fc.boolean(),
  category: fc.constantFrom(...CATEGORIES),
  mode: fc.constantFrom("free", "embedded", "disjoint"),
  before: nameArb(3),
  after: nameArb(3),
  unrelated: nameArb(6),
});

const categoryPickArb = fc.oneof(
  { weight: 2, arbitrary: fc.constant({ kind: "null" as const }) },
  { weight: 2, arbitrary: fc.constant({ kind: "empty" as const }) },
  {
    weight: 4,
    arbitrary: fc.record({
      kind: fc.constant("item" as const),
      index: fc.nat({ max: 100 }),
    }),
  },
  { weight: 1, arbitrary: fc.constant({ kind: "absent" as const }) },
);

const searchPickArb = fc.oneof(
  { weight: 1, arbitrary: fc.constant({ kind: "empty" as const }) },
  {
    weight: 4,
    arbitrary: fc.record({
      kind: fc.constant("substring" as const),
      index: fc.nat({ max: 100 }),
      from: fc.nat({ max: 100 }),
      length: fc.nat({ max: 100 }),
    }),
  },
  {
    weight: 1,
    arbitrary: fc.record({
      kind: fc.constant("any" as const),
      text: nameArb(4),
    }),
  },
);

const scenarioArb: fc.Arbitrary<Scenario> = fc
  .record({
    raw: fc.array(rawItemArb, { maxLength: 10 }),
    wantToBuyOnly: fc.boolean(),
    categoryPick: categoryPickArb,
    searchPick: searchPickArb,
  })
  .map(({ raw, wantToBuyOnly, categoryPick, searchPick }) => {
    const original = raw.map((r) => r.name);

    let searchText = "";
    if (searchPick.kind === "any") {
      searchText = searchPick.text;
    } else if (searchPick.kind === "substring" && raw.length > 0) {
      const chars = Array.from(original[searchPick.index % raw.length] ?? "");
      if (chars.length > 0) {
        const from = searchPick.from % chars.length;
        const to = from + 1 + (searchPick.length % (chars.length - from));
        searchText = chars.slice(from, to).join("");
      }
    }
    const searchChars = new Set(Array.from(searchText));

    const labels = new Map<StockItem, Label>();
    const items = raw.map((r, index) => {
      let name = r.name;
      let label: Label | null = null;
      if (r.mode === "embedded") {
        name = `${r.before}${searchText}${r.after}`;
        label = "embedded";
      } else if (r.mode === "disjoint" && searchText !== "") {
        name = Array.from(r.unrelated)
          .filter((ch) => !searchChars.has(ch))
          .join("");
        label = "disjoint";
      }
      const item = makeItem(index, { ...r, name });
      if (label) labels.set(item, label);
      return item;
    });

    let category: string | null = null;
    if (categoryPick.kind === "empty") category = "";
    else if (categoryPick.kind === "absent") category = ABSENT_CATEGORY;
    else if (categoryPick.kind === "item") {
      category =
        items.length > 0
          ? (items[categoryPick.index % items.length]?.category ??
            ABSENT_CATEGORY)
          : ABSENT_CATEGORY;
    }

    return {
      items,
      condition: { searchText, wantToBuyOnly, category },
      labels,
    };
  });

const EMPTY_CONDITION: FilterCondition = {
  searchText: "",
  wantToBuyOnly: false,
  category: null,
};

// 分布確認: 分類ごとの件数を数える。
function tally<T>(
  samples: T[],
  classes: Record<string, (sample: T) => boolean>,
): Record<string, number> {
  return Object.fromEntries(
    Object.entries(classes).map(([name, pred]) => [
      name,
      samples.filter(pred).length,
    ]),
  );
}

function expectEveryClassSeen(counts: Record<string, number>) {
  for (const [name, count] of Object.entries(counts)) {
    expect(count, name).toBeGreaterThan(0);
  }
}

const SAMPLE = { numRuns: 500, seed: 1 };

describe("filterStockItems のプロパティ", () => {
  describe("S-1: 条件をすべて満たす商品だけが、並び順のまま、漏れなく表示される", () => {
    // 他の 2 条件を通る商品（その条件だけが要素を外したかを見るための母集団）
    const passing = (
      { items, condition: c }: Scenario,
      ...parts: ((i: StockItem, c: FilterCondition) => boolean)[]
    ) => items.filter((item) => parts.every((part) => part(item, c)));

    it("生成器が S-1 の狙ったケースを実際に生成する", async () => {
      const samples = await fc.sample(scenarioArb, SAMPLE);
      // 500 件の実行を 30 回（seed を変えて）繰り返した各分類の最小件数:
      // 全分類が 12 件以上（最小は カテゴリの部分一致の罠 の 12、次いで
      // 結果が全件 の 37）。
      const counts = tally(samples, {
        結果が空: (s) =>
          s.items.length > 0 &&
          s.items.filter((i) => matches(i, s.condition)).length === 0,
        結果が全件: (s) =>
          s.items.length > 0 &&
          s.items.filter((i) => matches(i, s.condition)).length ===
            s.items.length,
        結果がその中間: (s) => {
          const n = s.items.filter((i) => matches(i, s.condition)).length;
          return n > 0 && n < s.items.length;
        },
        結果が2件以上: (s) =>
          s.items.filter((i) => matches(i, s.condition)).length >= 2,
        買いたいが効く: (s) => {
          const rest = passing(s, categoryPart, namePart);
          return (
            s.condition.wantToBuyOnly &&
            rest.some((i) => i.wantToBuy) &&
            rest.some((i) => !i.wantToBuy)
          );
        },
        カテゴリが効く: (s) => {
          const rest = passing(s, wantPart, namePart);
          const category = s.condition.category;
          return (
            !!category &&
            rest.some((i) => i.category === category) &&
            rest.some((i) => i.category !== category)
          );
        },
        カテゴリの部分一致の罠: (s) =>
          s.condition.category === "おかず" &&
          passing(s, wantPart, namePart).some(
            (i) => i.category === "おかずの素",
          ),
        カテゴリがnullで効かない: (s) =>
          s.condition.category === null &&
          new Set(passing(s, wantPart, namePart).map((i) => i.category)).size >=
            2,
        カテゴリが空文字で効かない: (s) =>
          s.condition.category === "" &&
          new Set(passing(s, wantPart, namePart).map((i) => i.category)).size >=
            2,
        名前が効く: (s) => {
          const rest = passing(s, wantPart, categoryPart);
          return (
            s.condition.searchText !== "" &&
            rest.some((i) => namePart(i, s.condition)) &&
            rest.some((i) => !namePart(i, s.condition))
          );
        },
        名前が先頭には現れない: (s) =>
          s.condition.searchText !== "" &&
          passing(s, wantPart, categoryPart, namePart).some(
            (i) => !occurrencesOf(i.name, s.condition.searchText).includes(0),
          ),
        名前が先頭にだけ現れる: (s) =>
          s.condition.searchText !== "" &&
          passing(s, wantPart, categoryPart, namePart).some(
            (i) => occurrencesOf(i.name, s.condition.searchText).join() === "0",
          ),
        埋め込みラベル: (s) =>
          s.items.some(
            (i) =>
              s.labels.get(i) === "embedded" &&
              wantPart(i, s.condition) &&
              categoryPart(i, s.condition),
          ),
        文字を共有しないラベル: (s) =>
          s.items.some((i) => s.labels.get(i) === "disjoint"),
      });

      expectEveryClassSeen(counts);
    });

    it("結果は入力の部分列（参照が同じで、順序が保たれる）", async () => {
      await fc.assert(
        fc.property(scenarioArb, ({ items, condition }) => {
          const result = filterStockItems(items, condition);

          expect(isSubsequence(result, items)).toBe(true);
        }),
      );
    });

    it("健全性: 結果のすべての要素が条件を満たす", async () => {
      await fc.assert(
        fc.property(scenarioArb, ({ items, condition }) => {
          const result = filterStockItems(items, condition);

          for (const item of result) {
            expect(matches(item, condition)).toBe(true);
          }
        }),
      );
    });

    it("完全性: 条件を満たす入力の要素はすべて結果にある", async () => {
      await fc.assert(
        fc.property(scenarioArb, ({ items, condition }) => {
          const result = filterStockItems(items, condition);

          for (const item of items) {
            if (matches(item, condition)) {
              expect(result).toContain(item);
            }
          }
        }),
      );
    });

    it("ラベル: 埋め込んだ名前の商品は結果にあり、文字を共有しない名前の商品は結果にない", async () => {
      await fc.assert(
        fc.property(scenarioArb, ({ items, condition, labels }) => {
          const result = filterStockItems(items, condition);

          for (const item of items) {
            const label = labels.get(item);
            if (
              label === "embedded" &&
              wantPart(item, condition) &&
              categoryPart(item, condition)
            ) {
              expect(result).toContain(item);
            }
            if (label === "disjoint") {
              expect(result).not.toContain(item);
            }
          }
        }),
      );
    });

    it("分解（AND）: 1 条件ずつ順に絞り込んだ結果が、まとめた条件の結果と一致する", async () => {
      const arb = fc.record({
        scenario: scenarioArb,
        order: fc.shuffledSubarray(["want", "category", "search"] as const, {
          minLength: 3,
          maxLength: 3,
        }),
      });

      await fc.assert(
        fc.property(arb, ({ scenario: { items, condition }, order }) => {
          const single = {
            want: {
              ...EMPTY_CONDITION,
              wantToBuyOnly: condition.wantToBuyOnly,
            },
            category: { ...EMPTY_CONDITION, category: condition.category },
            search: { ...EMPTY_CONDITION, searchText: condition.searchText },
          };
          const stepwise = order.reduce(
            (current, key) => filterStockItems(current, single[key]),
            items,
          );

          expectSameElements(stepwise, filterStockItems(items, condition));
        }),
      );
    });
  });

  describe("S-2: 条件を足すと減るだけ、外すと全件、かけ直しても同じ", () => {
    const strengthenArb = fc.record({
      scenario: scenarioArb,
      baseCategory: fc.constantFrom(null, ""),
      strongCategory: fc.constantFrom(...CATEGORIES, ABSENT_CATEGORY),
      before: nameArb(3),
      after: nameArb(3),
    });

    type Strengthen = {
      items: StockItem[];
      base: FilterCondition;
      strong: FilterCondition;
    };

    const wantStrengthened = ({
      scenario,
    }: {
      scenario: Scenario;
    }): Strengthen => ({
      items: scenario.items,
      base: { ...scenario.condition, wantToBuyOnly: false },
      strong: { ...scenario.condition, wantToBuyOnly: true },
    });
    const categoryStrengthened = ({
      scenario,
      baseCategory,
      strongCategory,
    }: {
      scenario: Scenario;
      baseCategory: string | null;
      strongCategory: string;
    }): Strengthen => ({
      items: scenario.items,
      base: { ...scenario.condition, category: baseCategory },
      strong: { ...scenario.condition, category: strongCategory },
    });
    const searchStrengthened = ({
      scenario,
      before,
      after,
    }: {
      scenario: Scenario;
      before: string;
      after: string;
    }): Strengthen => ({
      items: scenario.items,
      base: scenario.condition,
      strong: {
        ...scenario.condition,
        searchText: `${before === "" && after === "" ? "醤" : before}${scenario.condition.searchText}${after}`,
      },
    });

    it("生成器が S-2 の狙ったケースを実際に生成する", async () => {
      const samples = await fc.sample(strengthenArb, SAMPLE);
      // 500 件の実行を 30 回（seed を変えて）繰り返した各分類の最小件数:
      // 全分類が 130 件以上（最小は 冪等で1回目の結果が2件以上 の 130）。
      const counts = tally(samples, {
        買いたいを強めると減る: (s) => {
          const { items, strong } = wantStrengthened(s);
          return items.some(
            (i) =>
              !wantPart(i, strong) &&
              categoryPart(i, strong) &&
              namePart(i, strong),
          );
        },
        カテゴリを強めると減る: (s) => {
          const { items, strong } = categoryStrengthened(s);
          return items.some(
            (i) =>
              !categoryPart(i, strong) &&
              wantPart(i, strong) &&
              namePart(i, strong),
          );
        },
        検索を強めると減る: (s) => {
          const { items, base, strong } = searchStrengthened(s);
          return items.some(
            (i) =>
              namePart(i, base) &&
              !namePart(i, strong) &&
              wantPart(i, base) &&
              categoryPart(i, base),
          );
        },
        恒等で入力が2件以上: (s) => s.scenario.items.length >= 2,
        冪等で1回目の結果が2件以上: (s) =>
          s.scenario.items.filter((i) => matches(i, s.scenario.condition))
            .length >= 2,
      });

      expectEveryClassSeen(counts);
    });

    it("単調性（買いたい）: wantToBuyOnly を true にした結果は元の結果の部分列", async () => {
      await fc.assert(
        fc.property(strengthenArb, (s) => {
          const { items, base, strong } = wantStrengthened(s);

          expect(
            isSubsequence(
              filterStockItems(items, strong),
              filterStockItems(items, base),
            ),
          ).toBe(true);
        }),
      );
    });

    it("単調性（カテゴリ）: category を null / 空文字から文字列にした結果は元の結果の部分列", async () => {
      await fc.assert(
        fc.property(strengthenArb, (s) => {
          const { items, base, strong } = categoryStrengthened(s);

          expect(
            isSubsequence(
              filterStockItems(items, strong),
              filterStockItems(items, base),
            ),
          ).toBe(true);
        }),
      );
    });

    it("単調性（検索）: searchText を前後に伸ばした結果は元の結果の部分列", async () => {
      await fc.assert(
        fc.property(strengthenArb, (s) => {
          const { items, base, strong } = searchStrengthened(s);

          expect(
            isSubsequence(
              filterStockItems(items, strong),
              filterStockItems(items, base),
            ),
          ).toBe(true);
        }),
      );
    });

    it("恒等（null）: 空の条件は入力をそのまま返す", async () => {
      await fc.assert(
        fc.property(scenarioArb, ({ items }) => {
          expectSameElements(filterStockItems(items, EMPTY_CONDITION), items);
        }),
      );
    });

    it("恒等（空文字）: category が空文字の空の条件でも入力をそのまま返す", async () => {
      await fc.assert(
        fc.property(scenarioArb, ({ items }) => {
          expectSameElements(
            filterStockItems(items, { ...EMPTY_CONDITION, category: "" }),
            items,
          );
        }),
      );
    });

    it("冪等: 同じ条件で 2 回絞り込んでも結果が変わらない", async () => {
      await fc.assert(
        fc.property(scenarioArb, ({ items, condition }) => {
          const once = filterStockItems(items, condition);

          expectSameElements(filterStockItems(once, condition), once);
        }),
      );
    });
  });

  describe("S-3: 商品名検索の照合規則", () => {
    const fixed = (searchText: string): FilterCondition => ({
      searchText,
      wantToBuyOnly: false,
      category: null,
    });

    function plainItems(names: string[]): StockItem[] {
      return names.map((name, index) =>
        makeItem(index, { name, wantToBuy: false, category: CATEGORIES[0] }),
      );
    }

    describe("大文字小文字を区別する", () => {
      const CASE_CHARS = ["a", "b", "c", "A", "B", "C", "醤"] as const;
      const isLetter = (ch: string) => /^[A-Za-z]$/.test(ch);
      const swapCase = (ch: string) =>
        ch === ch.toLowerCase() ? ch.toUpperCase() : ch.toLowerCase();
      const caseStringArb = (maxLength: number, minLength = 0) =>
        fc.string({
          unit: fc.constantFrom(...CASE_CHARS),
          minLength,
          maxLength,
        });

      const caseArb = fc
        .record({
          core: caseStringArb(6, 1).filter((core) =>
            Array.from(core).some(isLetter),
          ),
          before: caseStringArb(3),
          after: caseStringArb(3),
          forced: fc.nat({ max: 100 }),
          mask: fc.array(fc.boolean(), { minLength: 6, maxLength: 6 }),
          others: fc.array(caseStringArb(6), { maxLength: 3 }),
        })
        .map(({ core, before, after, forced, mask, others }) => {
          const chars = Array.from(core);
          const letterAt = chars.flatMap((ch, i) => (isLetter(ch) ? [i] : []));
          const forcedAt = letterAt[forced % letterAt.length];
          const flipped = new Set(
            letterAt.filter((i) => i === forcedAt || mask[i]),
          );
          return {
            core,
            flippedText: chars
              .map((ch, i) => (flipped.has(i) ? swapCase(ch) : ch))
              .join(""),
            flipped,
            length: chars.length,
            names: [`${before}${core}${after}`, ...others],
          };
        });

      it("生成器が反転した英字を s の先頭・途中・末尾に置いた組を実際に生成する", async () => {
        const samples = (await fc.sample(caseArb, SAMPLE)).filter(
          (s) => !nameContains(s.names[0] ?? "", s.flippedText),
        );
        // 500 件の実行を 30 回（seed を変えて）繰り返した各分類の最小件数:
        // 全分類が 242 件以上（前提を通った組は 454 件以上）。
        const counts = tally(samples, {
          前提を通った組: () => true,
          先頭を反転: (s) => s.flipped.has(0),
          途中を反転: (s) =>
            Array.from(s.flipped).some((i) => i > 0 && i < s.length - 1),
          末尾を反転: (s) => s.flipped.has(s.length - 1),
        });

        expectEveryClassSeen(counts);
      });

      it("英字を反転した文字列では一致せず、反転する前の文字列では一致する", async () => {
        await fc.assert(
          fc.property(caseArb, ({ core, flippedText, names }) => {
            fc.pre(!nameContains(names[0] ?? "", flippedText));
            const items = plainItems(names);
            const target = items[0];

            expect(filterStockItems(items, fixed(flippedText))).not.toContain(
              target,
            );
            expect(filterStockItems(items, fixed(core))).toContain(target);
          }),
        );
      });
    });

    describe("全角と半角を区別する", () => {
      const WIDTH_CHARS = ["A", "Ａ", "a", "ａ", "ｶ", "ﾞ", "ガ", "カ", "醤"];
      const LETTER_TWINS: Record<string, string> = {
        A: "Ａ",
        Ａ: "A",
        a: "ａ",
        ａ: "a",
      };
      const widthStringArb = (maxLength: number, minLength = 0) =>
        fc.string({
          unit: fc.constantFrom(...WIDTH_CHARS),
          minLength,
          maxLength,
        });

      // ｶﾞ は 2 文字で 1 つの組として扱う。
      function tokensOf(core: string): string[] {
        const chars = Array.from(core);
        const tokens: string[] = [];
        for (let i = 0; i < chars.length; i++) {
          if (chars[i] === "ｶ" && chars[i + 1] === "ﾞ") {
            tokens.push("ｶﾞ");
            i++;
          } else {
            tokens.push(chars[i] ?? "");
          }
        }
        return tokens;
      }
      function twinOf(token: string): string | null {
        if (token in LETTER_TWINS) return LETTER_TWINS[token] ?? null;
        if (token === "ガ") return "ｶﾞ";
        if (token === "ｶﾞ") return "ガ";
        if (token === "カ") return "ｶ";
        if (token === "ｶ") return "カ";
        return null;
      }

      const widthArb = fc
        .record({
          core: widthStringArb(5, 1).filter((core) =>
            tokensOf(core).some((t) => twinOf(t) !== null),
          ),
          before: widthStringArb(3),
          after: widthStringArb(3),
          forced: fc.nat({ max: 100 }),
          mask: fc.array(fc.boolean(), { minLength: 6, maxLength: 6 }),
          others: fc.array(widthStringArb(6), { maxLength: 3 }),
        })
        .map(({ core, before, after, forced, mask, others }) => {
          const tokens = tokensOf(core);
          const replaceable = tokens.flatMap((t, i) =>
            twinOf(t) !== null ? [i] : [],
          );
          const forcedAt = replaceable[forced % replaceable.length];
          const replaced = new Set(
            replaceable.filter((i) => i === forcedAt || mask[i]),
          );
          return {
            core,
            widthText: tokens
              .map((t, i) => (replaced.has(i) ? (twinOf(t) ?? t) : t))
              .join(""),
            replacedTokens: Array.from(replaced).map((i) => tokens[i] ?? ""),
            names: [`${before}${core}${after}`, ...others],
          };
        });

      it("生成器が英字の幅違いと ｶﾞ↔ガ の置き換えを実際に生成する", async () => {
        const samples = (await fc.sample(widthArb, SAMPLE)).filter(
          (s) => !nameContains(s.names[0] ?? "", s.widthText),
        );
        // 500 件の実行を 30 回（seed を変えて）繰り返した各分類の最小件数:
        // 全分類が 105 件以上（最小は ガ↔ｶﾞ の置き換え の 105）。
        const counts = tally(samples, {
          前提を通った組: () => true,
          英字の置き換え: (s) =>
            s.replacedTokens.some((t) => t in LETTER_TWINS),
          "ガ↔ｶﾞ の置き換え": (s) =>
            s.replacedTokens.some((t) => t === "ガ" || t === "ｶﾞ"),
          "NFKC でだけ一致する組": (s) =>
            (s.names[0] ?? "")
              .normalize("NFKC")
              .includes(s.widthText.normalize("NFKC")),
        });

        expectEveryClassSeen(counts);
      });

      it("幅だけが違う文字列では一致しない", async () => {
        await fc.assert(
          fc.property(widthArb, ({ core, widthText, names }) => {
            fc.pre(!nameContains(names[0] ?? "", widthText));
            const items = plainItems(names);
            const target = items[0];

            expect(filterStockItems(items, fixed(widthText))).not.toContain(
              target,
            );
            expect(filterStockItems(items, fixed(core))).toContain(target);
          }),
        );
      });
    });

    describe("前後の空白も検索する文字として扱う", () => {
      const edgeArb = fc
        .record({
          core: nonSpaceNameArb(4, 1),
          front: fc.constantFrom("", HALF_SPACE, FULL_SPACE),
          back: fc.constantFrom("", HALF_SPACE, FULL_SPACE),
          before: nameArb(3),
          after: nameArb(3),
          plainBefore: nonSpaceNameArb(3),
          plainAfter: nonSpaceNameArb(3),
        })
        .filter(({ front, back }) => front !== "" || back !== "");

      it("生成器が空白を前・後・半角・全角に足した組を実際に生成する", async () => {
        const samples = await fc.sample(edgeArb, SAMPLE);
        // 500 件の実行を 30 回（seed を変えて）繰り返した各分類の最小件数:
        // 全分類が 110 件以上（最小は 前だけに足した の 110）。
        const counts = tally(samples, {
          前だけに足した: (s) => s.front !== "" && s.back === "",
          後ろだけに足した: (s) => s.front === "" && s.back !== "",
          両方に足した: (s) => s.front !== "" && s.back !== "",
          半角を含む: (s) => s.front === HALF_SPACE || s.back === HALF_SPACE,
          全角を含む: (s) => s.front === FULL_SPACE || s.back === FULL_SPACE,
        });

        expectEveryClassSeen(counts);
      });

      it("空白を足した文字列は、その空白を含む名前の商品だけに一致する", async () => {
        await fc.assert(
          fc.property(
            edgeArb,
            ({ core, front, back, before, after, plainBefore, plainAfter }) => {
              const text = `${front}${core}${back}`;
              const [withSpace, withoutSpace] = plainItems([
                `${before}${text}${after}`,
                `${plainBefore}${core}${plainAfter}`,
              ]);

              const result = filterStockItems(
                [withSpace, withoutSpace].filter((i) => i !== undefined),
                fixed(text),
              );

              expect(result).toContain(withSpace);
              expect(result).not.toContain(withoutSpace);
            },
          ),
        );
      });
    });

    describe("空白だけの検索", () => {
      const spaceOf = (width: "half" | "full") =>
        width === "half" ? HALF_SPACE : FULL_SPACE;
      const onlySpaceArb = fc.record({
        width: fc.constantFrom("half" as const, "full" as const),
        count: fc.constantFrom(1, 2),
        otherCount: fc.constantFrom(1, 2),
        before: nonSpaceNameArb(3),
        after: nonSpaceNameArb(3),
        plain: nonSpaceNameArb(5),
      });

      it("生成器が半角・全角それぞれで、もう一方の幅の空白だけを含む名前を実際に生成する", async () => {
        const samples = await fc.sample(onlySpaceArb, SAMPLE);
        // 500 件の実行を 30 回（seed を変えて）繰り返した各分類の最小件数:
        // 全分類が 216 件以上。
        const counts = tally(samples, {
          半角で検索: (s) => s.width === "half",
          全角で検索: (s) => s.width === "full",
          検索が2文字: (s) => s.count === 2,
        });

        expectEveryClassSeen(counts);
      });

      it("名前にその空白を含む商品だけが一致し、空白のない名前・別の幅の空白だけの名前は一致しない", async () => {
        await fc.assert(
          fc.property(
            onlySpaceArb,
            ({ width, count, otherCount, before, after, plain }) => {
              const text = spaceOf(width).repeat(count);
              const otherSpace = spaceOf(width === "half" ? "full" : "half");
              const items = plainItems([
                `${before}${text}${after}`,
                plain,
                `${before}${otherSpace.repeat(otherCount)}${after}`,
              ]);

              const result = filterStockItems(items, fixed(text));

              expect(result).toEqual([items[0]]);
            },
          ),
        );
      });
    });

    describe("検索文字列が空なら商品名で絞り込まない", () => {
      const emptySearchArb = fc.record({
        scenario: scenarioArb,
        newNames: fc.array(nameArb(6), { maxLength: 10 }),
      });
      const withEmptySearch = (c: FilterCondition): FilterCondition => ({
        ...c,
        searchText: "",
      });

      it("生成器が買いたい・カテゴリの部分で外れる商品を含む組を実際に生成する", async () => {
        const samples = await fc.sample(emptySearchArb, SAMPLE);
        // 500 件の実行を 30 回（seed を変えて）繰り返した各分類の最小件数:
        // 全分類が 140 件以上。
        const counts = tally(samples, {
          買いたいで外れる: ({ scenario: { items, condition: c } }) =>
            items.some(
              (i) =>
                !wantPart(i, withEmptySearch(c)) &&
                categoryPart(i, withEmptySearch(c)),
            ),
          カテゴリで外れる: ({ scenario: { items, condition: c } }) =>
            items.some(
              (i) =>
                !categoryPart(i, withEmptySearch(c)) &&
                wantPart(i, withEmptySearch(c)),
            ),
        });

        expectEveryClassSeen(counts);
      });

      it("(a) 結果は買いたい・カテゴリの条件だけで決まる", async () => {
        await fc.assert(
          fc.property(emptySearchArb, ({ scenario: { items, condition } }) => {
            const c = withEmptySearch(condition);

            const result = filterStockItems(items, c);

            const expectedIds = items
              .filter((i) => wantPart(i, c) && categoryPart(i, c))
              .map((i) => i.id)
              .sort();
            expect(result.map((i) => i.id).sort()).toEqual(expectedIds);
          }),
        );
      });

      it("(b) 商品名を入れ替えても、結果の id の列は変わらない", async () => {
        await fc.assert(
          fc.property(
            emptySearchArb,
            ({ scenario: { items, condition }, newNames }) => {
              const c = withEmptySearch(condition);
              const renamed = items.map((item, i) => ({
                ...item,
                name: newNames[i % Math.max(newNames.length, 1)] ?? "",
              }));

              expect(filterStockItems(renamed, c).map((i) => i.id)).toEqual(
                filterStockItems(items, c).map((i) => i.id),
              );
            },
          ),
        );
      });
    });
  });
});
