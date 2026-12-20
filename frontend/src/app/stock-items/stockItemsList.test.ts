import { describe, expect, it } from "vitest";
import type { StockItem } from "@/types/stockItem";
import {
  addStockItem,
  removeStockItem,
  replaceStockItem,
} from "./stockItemsList";

// Issue #371 design D1: 変更 API の応答で手元の一覧を書き換える純粋関数。
// 一覧はサーバーと同じ sortedAt の降順（時刻として比較）を保つ。

function item(id: string, sortedAt: string, name = `商品${id}`): StockItem {
  return {
    id,
    name,
    category: "調味料",
    imageUrl: null,
    sourceUrl: null,
    wantToBuy: false,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    sortedAt,
  };
}

const ids = (items: StockItem[]) => items.map((i) => i.id);

describe("addStockItem", () => {
  it("sortedAt の降順の位置に入れる", () => {
    const list = [
      item("a", "2026-12-20T03:00:00Z"),
      item("b", "2026-12-20T01:00:00Z"),
    ];

    expect(
      ids(addStockItem(list, item("new", "2026-12-20T04:00:00Z"))),
    ).toEqual(["new", "a", "b"]);
    expect(
      ids(addStockItem(list, item("new", "2026-12-20T02:00:00Z"))),
    ).toEqual(["a", "new", "b"]);
    expect(
      ids(addStockItem(list, item("new", "2026-12-20T00:00:00Z"))),
    ).toEqual(["a", "b", "new"]);
  });

  it("空の一覧に加えるとその 1 件だけになる", () => {
    expect(ids(addStockItem([], item("new", "2026-12-20T00:00:00Z")))).toEqual([
      "new",
    ]);
  });

  it("元の配列は変えない", () => {
    const list = [item("a", "2026-12-20T03:00:00Z")];
    addStockItem(list, item("new", "2026-12-20T04:00:00Z"));

    expect(ids(list)).toEqual(["a"]);
  });

  it("同じ id がすでにあれば、重複させずにその商品を置き換える", () => {
    const list = [
      item("a", "2026-12-20T03:00:00Z"),
      item("dup", "2026-12-20T02:00:00Z", "古い名前"),
      item("b", "2026-12-20T01:00:00Z"),
    ];

    const result = addStockItem(
      list,
      item("dup", "2026-12-20T04:00:00Z", "新しい名前"),
    );

    expect(ids(result)).toEqual(["dup", "a", "b"]);
    expect(result[0].name).toBe("新しい名前");
  });

  // Go の時刻は小数点以下の桁数が揃わない（末尾の 0 を落とす）。文字列で比べると
  // "…00Z" が "…00.5Z" より後ろ（新しい）と判定されてしまう（'Z' > '.'）。
  it("小数点以下の桁数が違う時刻も、文字列ではなく時刻として比べる", () => {
    const list = [item("whole", "2026-12-20T01:00:00Z")];

    expect(
      ids(addStockItem(list, item("half", "2026-12-20T01:00:00.5Z"))),
    ).toEqual(["half", "whole"]);

    const list2 = [item("short", "2026-12-20T01:00:00.1Z")];
    expect(
      ids(addStockItem(list2, item("long", "2026-12-20T01:00:00.12Z"))),
    ).toEqual(["long", "short"]);

    const list3 = [item("micro", "2026-12-20T01:00:00.123456Z")];
    expect(
      ids(addStockItem(list3, item("half", "2026-12-20T01:00:00.5Z"))),
    ).toEqual(["half", "micro"]);
  });

  it("同じ時刻の既存の商品どうしは、元の順序を保つ", () => {
    const list = [
      item("x", "2026-12-20T02:00:00Z"),
      item("y", "2026-12-20T02:00:00Z"),
      item("z", "2026-12-20T02:00:00Z"),
    ];

    const result = addStockItem(list, item("new", "2026-12-20T05:00:00Z"));

    expect(ids(result)).toEqual(["new", "x", "y", "z"]);
  });
});

describe("replaceStockItem", () => {
  it("sortedAt が変わっていなければ、同じ位置で中身だけ置き換える", () => {
    const list = [
      item("a", "2026-12-20T03:00:00Z"),
      item("b", "2026-12-20T02:00:00Z", "醤油"),
      item("c", "2026-12-20T01:00:00Z"),
    ];

    const result = replaceStockItem(
      list,
      item("b", "2026-12-20T02:00:00Z", "濃口醤油"),
    );

    expect(ids(result)).toEqual(["a", "b", "c"]);
    expect(result[1].name).toBe("濃口醤油");
  });

  it("sortedAt が新しくなっていれば、降順の位置（先頭）に移す", () => {
    const list = [
      item("a", "2026-12-20T03:00:00Z"),
      item("b", "2026-12-20T02:00:00Z"),
      item("c", "2026-12-20T01:00:00Z"),
    ];

    const result = replaceStockItem(list, item("c", "2026-12-20T04:00:00Z"));

    expect(ids(result)).toEqual(["c", "a", "b"]);
    expect(result[0].sortedAt).toBe("2026-12-20T04:00:00Z");
  });

  it("sortedAt が途中の位置に変わったら、その位置に移す", () => {
    const list = [
      item("a", "2026-12-20T03:00:00Z"),
      item("b", "2026-12-20T02:00:00Z"),
      item("c", "2026-12-20T01:00:00Z"),
    ];

    const result = replaceStockItem(list, item("a", "2026-12-20T01:30:00Z"));

    expect(ids(result)).toEqual(["b", "a", "c"]);
  });

  it("桁数が違うだけで同じ時刻なら、並びは変えない", () => {
    const list = [
      item("a", "2026-12-20T03:00:00Z"),
      item("b", "2026-12-20T02:00:00.5Z"),
      item("c", "2026-12-20T02:00:00Z"),
    ];

    const result = replaceStockItem(
      list,
      item("b", "2026-12-20T02:00:00.500Z", "名前を変えた"),
    );

    expect(ids(result)).toEqual(["a", "b", "c"]);
    expect(result[1].name).toBe("名前を変えた");
  });

  it("小数点以下の桁数が違う時刻へ動かすときも、時刻として比べる", () => {
    const list = [
      item("a", "2026-12-20T01:00:00.5Z"),
      item("b", "2026-12-20T01:00:00Z"),
      item("c", "2026-12-20T00:00:00Z"),
    ];

    // c を "…01:00:00.2Z" に動かすと、a（.5）と b（.0）の間に入る。
    const result = replaceStockItem(list, item("c", "2026-12-20T01:00:00.2Z"));

    expect(ids(result)).toEqual(["a", "c", "b"]);
  });

  it("同じ時刻のほかの商品どうしは、元の順序を保つ", () => {
    const list = [
      item("x", "2026-12-20T02:00:00Z"),
      item("y", "2026-12-20T02:00:00Z"),
      item("target", "2026-12-20T01:00:00Z"),
      item("z", "2026-12-20T02:00:00Z"),
    ];

    const result = replaceStockItem(
      list,
      item("target", "2026-12-20T05:00:00Z"),
    );

    expect(ids(result)).toEqual(["target", "x", "y", "z"]);
  });

  it("元の配列は変えない", () => {
    const list = [
      item("a", "2026-12-20T03:00:00Z"),
      item("b", "2026-12-20T02:00:00Z"),
    ];
    replaceStockItem(list, item("b", "2026-12-20T04:00:00Z"));

    expect(ids(list)).toEqual(["a", "b"]);
    expect(list[1].sortedAt).toBe("2026-12-20T02:00:00Z");
  });
});

describe("removeStockItem", () => {
  it("id が一致する商品だけを取り除き、残りの順序は変えない", () => {
    const list = [
      item("a", "2026-12-20T03:00:00Z"),
      item("b", "2026-12-20T02:00:00Z"),
      item("c", "2026-12-20T01:00:00Z"),
    ];

    expect(ids(removeStockItem(list, "b"))).toEqual(["a", "c"]);
  });

  it("一致する id がなければ、同じ並びのまま返す", () => {
    const list = [item("a", "2026-12-20T03:00:00Z")];

    expect(ids(removeStockItem(list, "missing"))).toEqual(["a"]);
  });

  it("元の配列は変えない", () => {
    const list = [
      item("a", "2026-12-20T03:00:00Z"),
      item("b", "2026-12-20T02:00:00Z"),
    ];
    removeStockItem(list, "a");

    expect(ids(list)).toEqual(["a", "b"]);
  });
});
