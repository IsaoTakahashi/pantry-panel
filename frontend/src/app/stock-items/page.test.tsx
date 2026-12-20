import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getInitialStockItems } from "./getInitialStockItems";
import StockItemsPage from "./page";

vi.mock("./getInitialStockItems", () => ({
  getInitialStockItems: vi.fn(),
}));
vi.mock("./StockItemsClient", () => ({
  default: ({
    initialItems,
    renderedAt,
  }: {
    initialItems: unknown;
    renderedAt?: unknown;
  }) => (
    <>
      <span>initialItems:{JSON.stringify(initialItems)}</span>
      <span>renderedAt:{String(renderedAt)}</span>
    </>
  ),
}));

afterEach(() => {
  vi.useRealTimers();
});

describe("StockItemsPage (Server Component)", () => {
  it("getInitialStockItems の結果を StockItemsClient に initialItems として渡す", async () => {
    vi.mocked(getInitialStockItems).mockResolvedValue([
      {
        id: "1",
        name: "商品A",
        category: "調味料",
        imageUrl: null,
        sourceUrl: null,
        wantToBuy: false,
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
        sortedAt: "2026-01-01T00:00:00Z",
      },
    ]);

    const element = await StockItemsPage();
    render(element);

    expect(screen.getByText(/"name":"商品A"/)).toBeInTheDocument();
  });

  it("getInitialStockItems が null を返したとき StockItemsClient に null を渡す", async () => {
    vi.mocked(getInitialStockItems).mockResolvedValue(null);

    const element = await StockItemsPage();
    render(element);

    expect(screen.getByText("initialItems:null")).toBeInTheDocument();
  });

  // 古さの判定（design.md D4）は「在庫を取得した時刻」と比べる。取得前の時刻を
  // 埋め込むと、遅い SSR の新しい一覧まで古く見えてしまう。
  it("在庫を取得し終えた時刻を renderedAt として StockItemsClient に渡す", async () => {
    vi.useFakeTimers({ now: 1_000, toFake: ["Date"] });
    vi.mocked(getInitialStockItems).mockImplementation(async () => {
      vi.setSystemTime(5_000);
      return [];
    });

    const element = await StockItemsPage();
    render(element);

    expect(screen.getByText("renderedAt:5000")).toBeInTheDocument();
  });
});
