import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import StockItemsClient from "@/app/stock-items/StockItemsClient";
import { fetchStockItems } from "@/lib/api";
import { useStockItemsRealtime } from "@/lib/useStockItemsRealtime";

vi.mock("@/lib/api");
vi.mock("@/lib/useStockItemsRealtime");
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));
vi.mock("framer-motion", () => {
  const div = ({
    children,
    initial: _i,
    animate: _a,
    exit: _e,
    transition: _t,
    drag: _drag,
    dragControls: _dc,
    dragListener: _dl,
    dragConstraints: _dcon,
    dragElastic: _de,
    onDragEnd: _ode,
    ...rest
  }: React.HTMLAttributes<HTMLDivElement> & Record<string, unknown>) => (
    <div {...rest}>{children}</div>
  );
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => (
      <>{children}</>
    ),
    m: { div },
    useDragControls: () => ({ start: vi.fn() }),
  };
});
vi.mock("@/components/AuthGuard", () => ({
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
const { mockSignOut, mockAuthState } = vi.hoisted(() => ({
  mockSignOut: vi.fn(),
  // mutable so individual tests can flip `loading` (authLoading) to exercise
  // the D5 skeleton-gate fix (`authLoading && initialItems === null`) without
  // affecting the other 27 tests, which all rely on loading: false.
  mockAuthState: { loading: false },
}));

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({
    // biome-ignore lint/suspicious/noExplicitAny: minimal mock; full Session type not needed in tests
    session: { access_token: "test-token" } as any,
    user: null,
    group: { groupId: "group-1", name: "我が家", role: "owner" },
    groups: [{ groupId: "group-1", name: "我が家", role: "owner" }],
    initialGroupId: "group-1",
    initialAuthenticated: false,
    loading: mockAuthState.loading,
    signInWithGoogle: vi.fn(),
    signOut: mockSignOut,
    refreshGroup: vi.fn(),
    switchGroup: vi.fn(),
  }),
}));

const mockItems = [
  {
    id: "1",
    name: "醤油",
    category: "調味料",
    imageUrl: null,
    sourceUrl: null,
    wantToBuy: false,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-02T00:00:00Z",
    sortedAt: "2026-01-02T00:00:00Z",
  },
  {
    id: "2",
    name: "味噌",
    category: "調味料",
    imageUrl: null,
    sourceUrl: null,
    wantToBuy: true,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    sortedAt: "2026-01-01T00:00:00Z",
  },
];

describe("StockItemsClient", () => {
  afterEach(() => {
    vi.restoreAllMocks(); // spyOn の復元
    vi.clearAllMocks(); // vi.mock 自動モックの呼び出し履歴クリア
    mockSignOut.mockClear();
    mockAuthState.loading = false;
  });

  it("ローディング中にloadingが表示される", async () => {
    const { fetchStockItems } = await import("@/lib/api");
    vi.mocked(fetchStockItems).mockReturnValue(new Promise(() => {})); // 解決しないPromiseを返す

    render(<StockItemsClient initialItems={null} renderedAt={Date.now()} />);
    expect(screen.getByText("Loading...")).toBeInTheDocument();
  });

  it("商品一覧が表示される", async () => {
    const { fetchStockItems } = await import("@/lib/api");
    vi.mocked(fetchStockItems).mockResolvedValue(mockItems);

    render(<StockItemsClient initialItems={null} renderedAt={Date.now()} />);
    await waitFor(() => {
      expect(screen.getByText("醤油")).toBeInTheDocument();
      expect(screen.getByText("味噌")).toBeInTheDocument();
    });
  });

  it("商品がないときからメッセージが表示される", async () => {
    const { fetchStockItems } = await import("@/lib/api");
    vi.mocked(fetchStockItems).mockResolvedValue([]);

    render(<StockItemsClient initialItems={null} renderedAt={Date.now()} />);
    await waitFor(() => {
      expect(screen.getByText("商品がありません")).toBeInTheDocument();
    });
  });

  it("APIエラー時にエラーメッセージが表示される", async () => {
    const { fetchStockItems } = await import("@/lib/api");
    vi.mocked(fetchStockItems).mockRejectedValue(new Error("HTTP 500"));

    render(<StockItemsClient initialItems={null} renderedAt={Date.now()} />);
    await waitFor(() => {
      expect(
        screen.getByText("商品を取得できませんでした"),
      ).toBeInTheDocument();
    });
  });

  it("削除ボタンをクリックし確認すると商品が削除される", async () => {
    const { fetchStockItems, deleteStockItem } = await import("@/lib/api");
    vi.mocked(fetchStockItems).mockResolvedValueOnce(mockItems);
    vi.mocked(deleteStockItem).mockResolvedValue(undefined);

    const user = userEvent.setup();
    render(<StockItemsClient initialItems={null} renderedAt={Date.now()} />);

    await waitFor(() => {
      expect(screen.getByText("醤油")).toBeInTheDocument();
    });

    const shoyuArticle = screen.getByRole("article", { name: "醤油" });
    await user.click(
      within(shoyuArticle).getByRole("button", { name: "削除" }),
    );

    // ConfirmDialog が表示されるので「確認」ボタンをクリック
    await user.click(screen.getByRole("button", { name: "確認" }));

    await waitFor(() => {
      expect(deleteStockItem).toHaveBeenCalledWith(
        "1",
        "test-token",
        "group-1",
      );
      expect(screen.queryByText("醤油")).not.toBeInTheDocument();
    });
  });

  it("削除確認でキャンセルすると削除されない", async () => {
    const { fetchStockItems, deleteStockItem } = await import("@/lib/api");
    vi.mocked(fetchStockItems).mockResolvedValue(mockItems);
    vi.mocked(deleteStockItem).mockResolvedValue(undefined);

    const user = userEvent.setup();
    render(<StockItemsClient initialItems={null} renderedAt={Date.now()} />);

    await waitFor(() => {
      expect(screen.getByText("醤油")).toBeInTheDocument();
    });

    const shoyuArticle = screen.getByRole("article", { name: "醤油" });
    await user.click(
      within(shoyuArticle).getByRole("button", { name: "削除" }),
    );

    // ConfirmDialog が表示されるので「キャンセル」ボタンをクリック
    await user.click(screen.getByRole("button", { name: "キャンセル" }));

    expect(deleteStockItem).not.toHaveBeenCalled();
    expect(screen.getByText("醤油")).toBeInTheDocument();
  });

  it("カードをクリックして編集すると一覧が更新される", async () => {
    const { fetchStockItems, updateStockItem } = await import("@/lib/api");
    const updatedItems = [{ ...mockItems[0], name: "濃口醤油" }, mockItems[1]];
    vi.mocked(fetchStockItems).mockResolvedValueOnce(mockItems);
    vi.mocked(updateStockItem).mockResolvedValue(updatedItems[0]);

    const user = userEvent.setup();
    render(<StockItemsClient initialItems={null} renderedAt={Date.now()} />);

    await waitFor(() => {
      expect(screen.getByText("醤油")).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: /醤油/ }));

    await user.clear(screen.getByLabelText("名前"));
    await user.type(screen.getByLabelText("名前"), "濃口醤油");
    await user.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() => {
      expect(updateStockItem).toHaveBeenCalledWith(
        "1",
        {
          name: "濃口醤油",
          category: "調味料",
        },
        "test-token",
        "group-1",
      );
      expect(screen.getByText("濃口醤油")).toBeInTheDocument();
    });
  });

  it.each([
    {
      label: "409（重複名）",
      error: new Error("HTTP 409"),
      message: "その商品は登録済みです",
    },
    {
      label: "その他のエラー",
      error: new Error("HTTP 500"),
      message: "保存できませんでした",
    },
  ])(
    "編集の保存が $label で失敗するとモーダル内にエラーが出て閉じず、一覧が残る（#377）",
    async ({ error, message }) => {
      const { fetchStockItems, updateStockItem } = await import("@/lib/api");
      vi.mocked(fetchStockItems).mockResolvedValue(mockItems);
      vi.mocked(updateStockItem).mockRejectedValue(error);

      const user = userEvent.setup();
      render(<StockItemsClient initialItems={null} renderedAt={Date.now()} />);

      await waitFor(() => {
        expect(screen.getByText("醤油")).toBeInTheDocument();
      });

      await user.click(screen.getByRole("button", { name: /醤油/ }));
      await user.clear(screen.getByLabelText("名前"));
      await user.type(screen.getByLabelText("名前"), "味噌");
      await user.click(screen.getByRole("button", { name: "保存" }));

      const dialog = await screen.findByRole("dialog");
      await waitFor(() => {
        expect(within(dialog).getByText(message)).toBeInTheDocument();
      });
      expect(screen.getByRole("dialog")).toBeInTheDocument();
      expect(screen.getByLabelText("名前")).toHaveValue("味噌");
      expect(screen.getAllByRole("article")).toHaveLength(mockItems.length);
      expect(
        screen.queryByText("商品を取得できませんでした"),
      ).not.toBeInTheDocument();
    },
  );

  it("トグルボタンをクリックするとwantToBuyが反転し一覧が更新される", async () => {
    const { fetchStockItems, updateStockItem } = await import("@/lib/api");
    const toggledItems = [{ ...mockItems[0], wantToBuy: true }, mockItems[1]];
    vi.mocked(fetchStockItems).mockResolvedValueOnce(mockItems);
    vi.mocked(updateStockItem).mockResolvedValue(toggledItems[0]);

    const user = userEvent.setup();
    render(<StockItemsClient initialItems={null} renderedAt={Date.now()} />);

    await waitFor(() => {
      expect(screen.getByText("醤油")).toBeInTheDocument();
    });

    const shoyuArticle = screen.getByRole("article", { name: "醤油" });
    await user.click(
      within(shoyuArticle).getByRole("button", { name: "want to buy" }),
    );

    await waitFor(() => {
      expect(updateStockItem).toHaveBeenCalledWith(
        "1",
        { wantToBuy: true },
        "test-token",
        "group-1",
      );
    });

    await waitFor(() => {
      const updatedShoyuArticle = screen.getByRole("article", { name: "醤油" });
      expect(
        within(updatedShoyuArticle).getByRole("button", { name: "削除" }),
      ).toBeDisabled();
    });
  });

  it("検索入力で絞り込まれ、クリアで戻る", async () => {
    const { fetchStockItems } = await import("@/lib/api");
    vi.mocked(fetchStockItems).mockResolvedValue(mockItems);

    const user = userEvent.setup();
    render(<StockItemsClient initialItems={null} renderedAt={Date.now()} />);

    // 初期: 両方表示
    await waitFor(() => {
      expect(screen.getByText("醤油")).toBeInTheDocument();
      expect(screen.getByText("味噌")).toBeInTheDocument();
    });

    // "醤" を入力 → 醤油のみ
    await user.type(screen.getByRole("searchbox"), "醤");
    expect(screen.getByText("醤油")).toBeInTheDocument();
    expect(screen.queryByText("味噌")).not.toBeInTheDocument();

    // クリアで両方戻る
    await user.click(screen.getByRole("button", { name: "クリア" }));
    expect(screen.getByText("醤油")).toBeInTheDocument();
    expect(screen.getByText("味噌")).toBeInTheDocument();
  });

  it("「買いたいものだけ」ON で wantToBuy=false が消える", async () => {
    const { fetchStockItems } = await import("@/lib/api");
    vi.mocked(fetchStockItems).mockResolvedValue(mockItems);

    const user = userEvent.setup();
    render(<StockItemsClient initialItems={null} renderedAt={Date.now()} />);

    await waitFor(() => {
      expect(screen.getByText("醤油")).toBeInTheDocument();
      expect(screen.getByText("味噌")).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: "買いたいものだけ" }));

    expect(screen.queryByText("醤油")).not.toBeInTheDocument(); // wantToBuy: false → 消える
    expect(screen.getByText("味噌")).toBeInTheDocument(); // wantToBuy: true → 残る
  });

  it("フィルタで 0 件のとき「該当する商品がありません」が表示される", async () => {
    const { fetchStockItems } = await import("@/lib/api");
    vi.mocked(fetchStockItems).mockResolvedValue(mockItems);

    const user = userEvent.setup();
    render(<StockItemsClient initialItems={null} renderedAt={Date.now()} />);

    await waitFor(() => {
      expect(screen.getByText("醤油")).toBeInTheDocument();
    });

    await user.type(screen.getByRole("searchbox"), "なすび");

    expect(screen.getByText("該当する商品がありません")).toBeInTheDocument();
    // raw 0 件メッセージは出ないことも確認 (Decision 6 の区別)
    expect(screen.queryByText("商品がありません")).not.toBeInTheDocument();
  });

  it("初期表示は通常モードで、各カードに削除ボタンが見える", async () => {
    const { fetchStockItems } = await import("@/lib/api");
    vi.mocked(fetchStockItems).mockResolvedValue(mockItems);

    render(<StockItemsClient initialItems={null} renderedAt={Date.now()} />);
    await waitFor(() => {
      expect(screen.getByText("醤油")).toBeInTheDocument();
    });

    const shoyuArticle = screen.getByRole("article", { name: "醤油" });
    expect(
      within(shoyuArticle).getByRole("button", { name: "削除" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "表示モード" })).toHaveAttribute(
      "aria-checked",
      "false",
    );
  });

  it("表示モードトグルでシンプルにすると各カードから削除ボタンが消える", async () => {
    const { fetchStockItems } = await import("@/lib/api");
    vi.mocked(fetchStockItems).mockResolvedValue(mockItems);

    const user = userEvent.setup();
    render(<StockItemsClient initialItems={null} renderedAt={Date.now()} />);

    await waitFor(() => {
      expect(screen.getByText("醤油")).toBeInTheDocument();
    });

    await user.click(screen.getByRole("switch", { name: "表示モード" }));

    const shoyuArticle = screen.getByRole("article", { name: "醤油" });
    expect(
      within(shoyuArticle).queryByRole("button", { name: "削除" }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "表示モード" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
  });

  it("シンプルモードで 🛒 をクリックすると wantToBuy がトグルされる", async () => {
    const { fetchStockItems, updateStockItem } = await import("@/lib/api");
    const toggledItems = [{ ...mockItems[0], wantToBuy: true }, mockItems[1]];
    vi.mocked(fetchStockItems).mockResolvedValueOnce(mockItems);
    vi.mocked(updateStockItem).mockResolvedValue(toggledItems[0]);

    const user = userEvent.setup();
    render(<StockItemsClient initialItems={null} renderedAt={Date.now()} />);

    await waitFor(() => {
      expect(screen.getByText("醤油")).toBeInTheDocument();
    });

    await user.click(screen.getByRole("switch", { name: "表示モード" }));

    const shoyuArticle = screen.getByRole("article", { name: "醤油" });
    await user.click(
      within(shoyuArticle).getByRole("button", { name: "want to buy" }),
    );

    await waitFor(() => {
      expect(updateStockItem).toHaveBeenCalledWith(
        "1",
        { wantToBuy: true },
        "test-token",
        "group-1",
      );
    });
  });

  it("シンプルモードでカードをクリックすると編集モーダルが開く", async () => {
    const { fetchStockItems } = await import("@/lib/api");
    vi.mocked(fetchStockItems).mockResolvedValue(mockItems);

    const user = userEvent.setup();
    render(<StockItemsClient initialItems={null} renderedAt={Date.now()} />);

    await waitFor(() => {
      expect(screen.getByText("醤油")).toBeInTheDocument();
    });

    await user.click(screen.getByRole("switch", { name: "表示モード" }));

    await user.click(screen.getByRole("button", { name: /醤油/ }));

    expect(screen.getByLabelText("名前")).toBeInTheDocument();
  });

  it("Realtime 通知で fetchStockItems が再取得される", async () => {
    vi.mocked(fetchStockItems)
      .mockResolvedValueOnce(mockItems)
      .mockResolvedValueOnce(mockItems);

    let captureOnChange: (() => void) | undefined;
    vi.mocked(useStockItemsRealtime).mockImplementation((cb) => {
      captureOnChange = cb;
    });

    render(<StockItemsClient initialItems={null} renderedAt={Date.now()} />);
    await screen.findByText("醤油");

    const callsBefore = vi.mocked(fetchStockItems).mock.calls.length;
    captureOnChange?.();
    await waitFor(() => {
      expect(fetchStockItems).toHaveBeenCalledTimes(callsBefore + 1);
    });
  });

  it("検索テキスト入力済み状態で「商品を追加」を押すと CreateItemModal の名前フィールドに初期値がセットされる", async () => {
    // Scenario: B-4
    const { fetchStockItems } = await import("@/lib/api");
    vi.mocked(fetchStockItems).mockResolvedValue(mockItems);

    const user = userEvent.setup();
    render(<StockItemsClient initialItems={null} renderedAt={Date.now()} />);

    await waitFor(() => {
      expect(screen.getByText("醤油")).toBeInTheDocument();
    });

    await user.type(screen.getByRole("searchbox"), "醤油");
    await user.click(screen.getByRole("button", { name: "商品を追加" }));

    expect(screen.getByLabelText("名前")).toHaveValue("醤油");
  });

  it("カテゴリフィルタ選択済み状態で「商品を追加」を押すと CreateItemModal のカテゴリフィールドに初期値がセットされる", async () => {
    // Scenario: B-5
    const { fetchStockItems } = await import("@/lib/api");
    vi.mocked(fetchStockItems).mockResolvedValue(mockItems);

    const user = userEvent.setup();
    render(<StockItemsClient initialItems={null} renderedAt={Date.now()} />);

    await waitFor(() => {
      expect(screen.getByText("醤油")).toBeInTheDocument();
    });

    await user.selectOptions(screen.getByLabelText("カテゴリ"), "調味料");
    await user.click(screen.getByRole("button", { name: "商品を追加" }));

    const categorySelect = screen.getAllByLabelText("カテゴリ");
    // CreateItemModal の カテゴリ select はモーダル内にある
    const modalCategorySelect = categorySelect.find(
      (el) => el.closest('[role="dialog"]') !== null,
    );
    expect(modalCategorySelect).toHaveValue("調味料");
  });

  it("買い物リストフィルタ ON 状態で「商品を追加」を押すと「買いたい」ボタンが aria-pressed=true になる", async () => {
    // Scenario: B-6
    const { fetchStockItems } = await import("@/lib/api");
    vi.mocked(fetchStockItems).mockResolvedValue(mockItems);

    const user = userEvent.setup();
    render(<StockItemsClient initialItems={null} renderedAt={Date.now()} />);

    await waitFor(() => {
      expect(screen.getByText("醤油")).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: "買いたいものだけ" }));
    // 醤油 (wantToBuy:false) が消えることを確認してフィルタが ON になったことを確認
    expect(screen.queryByText("醤油")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "商品を追加" }));

    expect(screen.getByRole("button", { name: "買いたい" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("フィルターを設定した状態で商品作成に成功すると検索・買いたいだけ・カテゴリの全フィルターがリセットされる", async () => {
    // Scenario: S-1, S-2, S-3
    const { fetchStockItems, createStockItem } = await import("@/lib/api");
    const newItem = {
      id: "3",
      name: "みりん",
      category: "調味料",
      imageUrl: null,
      sourceUrl: null,
      wantToBuy: false,
      createdAt: "2026-01-03T00:00:00Z",
      updatedAt: "2026-01-03T00:00:00Z",
      sortedAt: "2026-01-03T00:00:00Z",
    };
    vi.mocked(fetchStockItems).mockResolvedValueOnce(mockItems);
    vi.mocked(createStockItem).mockResolvedValue(newItem);

    const user = userEvent.setup();
    render(<StockItemsClient initialItems={null} renderedAt={Date.now()} />);

    await waitFor(() => {
      expect(screen.getByText("醤油")).toBeInTheDocument();
    });

    await user.type(screen.getByRole("searchbox"), "醤油");
    await user.click(screen.getByRole("button", { name: "買いたいものだけ" }));
    await user.selectOptions(screen.getByLabelText("カテゴリ"), "調味料");

    await user.click(screen.getByRole("button", { name: "商品を追加" }));
    await user.click(screen.getByRole("button", { name: "追加" }));

    await waitFor(() => {
      expect(createStockItem).toHaveBeenCalled();
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    expect(screen.getByRole("searchbox")).toHaveValue("");
    expect(
      screen.getByRole("button", { name: "買いたいものだけ" }),
    ).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByLabelText("カテゴリ")).toHaveValue("");
  });

  it("商品作成が失敗した場合はフィルターが維持されモーダルが開いたままになる", async () => {
    // Scenario: S-4
    const { fetchStockItems, createStockItem } = await import("@/lib/api");
    vi.mocked(fetchStockItems).mockResolvedValue(mockItems);
    vi.mocked(createStockItem).mockRejectedValue(new Error("HTTP 409"));

    const user = userEvent.setup();
    render(<StockItemsClient initialItems={null} renderedAt={Date.now()} />);

    await waitFor(() => {
      expect(screen.getByText("醤油")).toBeInTheDocument();
    });

    await user.type(screen.getByRole("searchbox"), "醤油");
    await user.click(screen.getByRole("button", { name: "商品を追加" }));
    await user.click(screen.getByRole("button", { name: "追加" }));

    await waitFor(() => {
      expect(screen.getByText("その商品は登録済みです")).toBeInTheDocument();
    });

    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByRole("searchbox")).toHaveValue("醤油");
  });

  it("URL登録フロー経由で商品作成に成功した場合もフィルターがリセットされる", async () => {
    // Scenario: S-5
    const { fetchStockItems, createStockItem, extractFromUrlStream } =
      await import("@/lib/api");
    const newItem = {
      id: "3",
      name: "みりん",
      category: "調味料",
      imageUrl: null,
      sourceUrl: "https://example.com/product",
      wantToBuy: false,
      createdAt: "2026-01-03T00:00:00Z",
      updatedAt: "2026-01-03T00:00:00Z",
      sortedAt: "2026-01-03T00:00:00Z",
    };
    vi.mocked(fetchStockItems).mockResolvedValueOnce(mockItems);
    vi.mocked(createStockItem).mockResolvedValue(newItem);
    vi.mocked(extractFromUrlStream).mockImplementation(
      async (_url, _onProgress, onDone) => {
        onDone({ name: "みりん", imageUrl: null });
      },
    );

    const user = userEvent.setup();
    render(<StockItemsClient initialItems={null} renderedAt={Date.now()} />);

    await waitFor(() => {
      expect(screen.getByText("醤油")).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: "買いたいものだけ" }));
    await user.click(screen.getByRole("button", { name: "URLから追加" }));

    const urlDialog = screen.getByRole("dialog");
    await user.type(
      within(urlDialog).getByRole("textbox"),
      "https://example.com/product",
    );
    await user.click(within(urlDialog).getByRole("button", { name: "抽出" }));

    await waitFor(() => {
      expect(screen.getByLabelText("名前")).toHaveValue("みりん");
    });

    await user.click(screen.getByRole("button", { name: "追加" }));

    await waitFor(() => {
      expect(createStockItem).toHaveBeenCalled();
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    expect(
      screen.getByRole("button", { name: "買いたいものだけ" }),
    ).toHaveAttribute("aria-pressed", "false");
  });

  it("URL登録フローで画像付きの作成をし、画像の更新だけが失敗すると、モーダルが閉じて帯が出る", async () => {
    // Scenario: S-6
    const {
      fetchStockItems,
      createStockItem,
      updateStockItem,
      extractFromUrlStream,
    } = await import("@/lib/api");
    const newItem = {
      id: "3",
      name: "みりん",
      category: "調味料",
      imageUrl: null,
      sourceUrl: "https://example.com/product",
      wantToBuy: false,
      createdAt: "2026-01-03T00:00:00Z",
      updatedAt: "2026-01-03T00:00:00Z",
      sortedAt: "2026-01-03T00:00:00Z",
    };
    vi.mocked(fetchStockItems).mockResolvedValueOnce(mockItems);
    vi.mocked(createStockItem).mockResolvedValue(newItem);
    vi.mocked(updateStockItem).mockRejectedValue(new Error("HTTP 500"));
    vi.mocked(extractFromUrlStream).mockImplementation(
      async (_url, _onProgress, onDone) => {
        onDone({ name: "みりん", imageUrl: "https://example.com/m.jpg" });
      },
    );

    const user = userEvent.setup();
    render(<StockItemsClient initialItems={null} renderedAt={Date.now()} />);
    await waitFor(() => {
      expect(screen.getByText("醤油")).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: "買いたいものだけ" }));
    await user.click(screen.getByRole("button", { name: "URLから追加" }));
    const urlDialog = screen.getByRole("dialog");
    await user.type(
      within(urlDialog).getByRole("textbox"),
      "https://example.com/product",
    );
    await user.click(within(urlDialog).getByRole("button", { name: "抽出" }));
    await waitFor(() => {
      expect(screen.getByLabelText("名前")).toHaveValue("みりん");
    });
    await user.click(screen.getByRole("button", { name: "追加" }));

    await waitFor(() => {
      expect(updateStockItem).toHaveBeenCalledWith(
        "3",
        { imageUrl: "https://example.com/m.jpg" },
        expect.anything(),
        expect.anything(),
      );
    });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "商品は追加しましたが、画像を設定できませんでした",
    );
    expect(screen.getByText("みりん").closest("article")).not.toBeNull();
    expect(screen.queryByText("追加できませんでした")).not.toBeInTheDocument();
    expect(screen.queryByText(/HTTP 500/)).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "買いたいものだけ" }),
    ).toHaveAttribute("aria-pressed", "false");
  });

  it("商品名を編集して保存したとき updateStockItem の引数に sortedAt が含まれない", async () => {
    // Scenario: D-3
    const { fetchStockItems, updateStockItem } = await import("@/lib/api");
    const updatedItems = [{ ...mockItems[0], name: "濃口醤油" }, mockItems[1]];
    vi.mocked(fetchStockItems).mockResolvedValueOnce(mockItems);
    vi.mocked(updateStockItem).mockResolvedValue(updatedItems[0]);

    const user = userEvent.setup();
    render(<StockItemsClient initialItems={null} renderedAt={Date.now()} />);

    await waitFor(() => {
      expect(screen.getByText("醤油")).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: /醤油/ }));
    await user.clear(screen.getByLabelText("名前"));
    await user.type(screen.getByLabelText("名前"), "濃口醤油");
    await user.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() => {
      expect(updateStockItem).toHaveBeenCalledWith(
        "1",
        expect.not.objectContaining({ sortedAt: expect.anything() }),
        "test-token",
        "group-1",
      );
    });
  });

  it("wantToBuy=true の商品を OFF にしたとき updateStockItem の引数に sortedAt が含まれない", async () => {
    // Scenario: E-2
    const { fetchStockItems, updateStockItem } = await import("@/lib/api");
    const toggledItems = [mockItems[0], { ...mockItems[1], wantToBuy: false }];
    vi.mocked(fetchStockItems).mockResolvedValueOnce(mockItems);
    vi.mocked(updateStockItem).mockResolvedValue(toggledItems[1]);

    const user = userEvent.setup();
    render(<StockItemsClient initialItems={null} renderedAt={Date.now()} />);

    await waitFor(() => {
      expect(screen.getByText("味噌")).toBeInTheDocument();
    });

    const misoArticle = screen.getByRole("article", { name: "味噌" });
    await user.click(
      within(misoArticle).getByRole("button", { name: "want to buy" }),
    );

    await waitFor(() => {
      expect(updateStockItem).toHaveBeenCalledWith(
        "2",
        expect.not.objectContaining({ sortedAt: expect.anything() }),
        "test-token",
        "group-1",
      );
    });
  });

  it("ヘッダーのサインアウトボタンをクリックすると signOut が呼ばれる", async () => {
    // Scenario: K-4
    const { fetchStockItems } = await import("@/lib/api");
    vi.mocked(fetchStockItems).mockResolvedValue(mockItems);

    const user = userEvent.setup();
    render(<StockItemsClient initialItems={null} renderedAt={Date.now()} />);

    await waitFor(() => {
      expect(screen.getByText("醤油")).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: "サインアウト" }));

    expect(mockSignOut).toHaveBeenCalledTimes(1);
  });

  it("initialItems が渡されるとフェッチせずスケルトンをスキップし即座に一覧を表示する", async () => {
    const { fetchStockItems } = await import("@/lib/api");
    const initialItems = [
      {
        id: "1",
        name: "SSR商品",
        category: "調味料",
        imageUrl: null,
        sourceUrl: null,
        wantToBuy: false,
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
        sortedAt: "2026-01-01T00:00:00Z",
      },
    ];

    render(
      <StockItemsClient initialItems={initialItems} renderedAt={Date.now()} />,
    );

    expect(screen.getByText("SSR商品")).toBeInTheDocument();
    expect(fetchStockItems).not.toHaveBeenCalled();
  });

  it("initialItems が null のとき従来通りスケルトンを表示してからフェッチする", async () => {
    const { fetchStockItems } = await import("@/lib/api");
    vi.mocked(fetchStockItems).mockReturnValue(new Promise(() => {}));

    render(<StockItemsClient initialItems={null} renderedAt={Date.now()} />);

    expect(screen.getByText("Loading...")).toBeInTheDocument();
  });

  it("authLoading が true でも initialItems があればスケルトンをスキップし一覧を表示する（D5）", async () => {
    // 他の27件は AuthContext モックの loading: false に依存しているため、この
    // gate（authLoading && initialItems === null）の authLoading=true 分岐は
    // どのテストでも実際には通っていない。mockAuthState.loading を明示的に
    // true にして初めてこの分岐を検証できる。
    mockAuthState.loading = true;
    const { fetchStockItems } = await import("@/lib/api");
    const initialItems = [
      {
        id: "1",
        name: "SSR商品（authLoading中）",
        category: "調味料",
        imageUrl: null,
        sourceUrl: null,
        wantToBuy: false,
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
        sortedAt: "2026-01-01T00:00:00Z",
      },
    ];

    render(
      <StockItemsClient initialItems={initialItems} renderedAt={Date.now()} />,
    );

    expect(screen.getByText("SSR商品（authLoading中）")).toBeInTheDocument();
    expect(fetchStockItems).not.toHaveBeenCalled();
  });
});

// Issue #379: 買いたいの切り替え・削除・画像の変更が失敗しても一覧は残し、
// 一覧の上（FilterBar の上）に role="alert" の帯で知らせる。
describe("StockItemsClient: 変更の失敗は一覧を残したまま帯で知らせる", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.resetAllMocks();
  });

  async function renderList() {
    const { fetchStockItems } = await import("@/lib/api");
    vi.mocked(fetchStockItems).mockResolvedValue(mockItems);
    const user = userEvent.setup();
    render(<StockItemsClient initialItems={null} renderedAt={Date.now()} />);
    await screen.findByText("醤油");
    return user;
  }

  function expectListStillVisible() {
    expect(screen.getByRole("article", { name: "醤油" })).toBeInTheDocument();
    expect(screen.getByRole("article", { name: "味噌" })).toBeInTheDocument();
    expect(
      screen.queryByText("商品を取得できませんでした"),
    ).not.toBeInTheDocument();
  }

  async function clickToggle(user: ReturnType<typeof userEvent.setup>) {
    const shoyuArticle = screen.getByRole("article", { name: "醤油" });
    await user.click(
      within(shoyuArticle).getByRole("button", { name: "want to buy" }),
    );
  }

  it("買いたいの切り替えが失敗すると、一覧の上に帯が出て一覧は残る", async () => {
    const { updateStockItem } = await import("@/lib/api");
    vi.mocked(updateStockItem).mockRejectedValueOnce(new Error("HTTP 500"));
    const user = await renderList();

    await clickToggle(user);
    await waitFor(() => expect(updateStockItem).toHaveBeenCalled());

    const banner = await screen.findByRole("alert");
    expect(banner).toHaveTextContent("買いたいの切り替えに失敗しました");
    expectListStillVisible();
    // 帯は絞り込み（FilterBar）と一覧より前（上）にある
    const search = screen.getByRole("searchbox", { name: "検索" });
    expect(
      banner.compareDocumentPosition(search) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      banner.compareDocumentPosition(
        screen.getByRole("article", { name: "醤油" }),
      ) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    // 楽観的な切り替えは戻る
    expect(
      within(screen.getByRole("article", { name: "醤油" })).getByRole(
        "button",
        { name: "want to buy" },
      ),
    ).toHaveAttribute("aria-pressed", "false");
  });

  it("削除が失敗すると、帯が出て商品は一覧に残る", async () => {
    const { deleteStockItem } = await import("@/lib/api");
    vi.mocked(deleteStockItem).mockRejectedValueOnce(new Error("HTTP 500"));
    const user = await renderList();

    const shoyuArticle = screen.getByRole("article", { name: "醤油" });
    await user.click(
      within(shoyuArticle).getByRole("button", { name: "削除" }),
    );
    await user.click(await screen.findByRole("button", { name: "確認" }));
    await waitFor(() => expect(deleteStockItem).toHaveBeenCalled());

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "削除できませんでした",
    );
    expectListStillVisible();
  });

  it("画像の変更が失敗すると、帯が出て一覧は残る", async () => {
    const { searchImages, updateStockItem } = await import("@/lib/api");
    vi.mocked(searchImages).mockResolvedValue([
      {
        imageUrl: "https://x/a.jpg",
        thumbnailUrl: "https://x/a-t.jpg",
        title: "候補A",
      },
    ]);
    vi.mocked(updateStockItem).mockRejectedValueOnce(new Error("HTTP 500"));
    const user = await renderList();

    const shoyuArticle = screen.getByRole("article", { name: "醤油" });
    await user.click(
      within(shoyuArticle).getByRole("button", { name: "画像を設定" }),
    );
    await user.click(await screen.findByAltText("候補A"));
    await waitFor(() =>
      expect(updateStockItem).toHaveBeenCalledWith(
        "1",
        { imageUrl: "https://x/a.jpg" },
        "test-token",
        "group-1",
      ),
    );

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "画像を変更できませんでした",
    );
    // 画像選択のダイアログ（aria-modal）が開いたままだと帯がその裏に隠れる
    expect(
      screen.queryByRole("dialog", { name: "画像を選択" }),
    ).not.toBeInTheDocument();
    expectListStillVisible();
  });

  it("「エラーを閉じる」を押すと帯が消え、一覧は残る", async () => {
    const { updateStockItem } = await import("@/lib/api");
    vi.mocked(updateStockItem).mockRejectedValueOnce(new Error("HTTP 500"));
    const user = await renderList();

    await clickToggle(user);
    await waitFor(() => expect(updateStockItem).toHaveBeenCalled());
    const banner = await screen.findByRole("alert");

    await user.click(
      within(banner).getByRole("button", { name: "エラーを閉じる" }),
    );

    await waitFor(() =>
      expect(screen.queryByRole("alert")).not.toBeInTheDocument(),
    );
    expectListStillVisible();
  });

  it("帯が出たあと、買いたいの切り替えが成功すると帯が消える", async () => {
    const { updateStockItem } = await import("@/lib/api");
    vi.mocked(updateStockItem)
      .mockRejectedValueOnce(new Error("HTTP 500"))
      .mockResolvedValueOnce({
        ...mockItems[0],
        wantToBuy: true,
        sortedAt: "2026-01-03T00:00:00Z",
      });
    const user = await renderList();

    await clickToggle(user);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "買いたいの切り替えに失敗しました",
    );

    await clickToggle(user);
    await waitFor(() => expect(updateStockItem).toHaveBeenCalledTimes(2));

    await waitFor(() =>
      expect(screen.queryByRole("alert")).not.toBeInTheDocument(),
    );
    expectListStillVisible();
  });
});

// Issue #408: 「買いたい」の PATCH の保留中は、その商品のトグルと削除を無効にする。
// 他の商品は影響を受けない。DELETE が PATCH より先に届いて 409 になるのを防ぐ。
describe("StockItemsClient: 買いたいの切り替えの保留中は、その商品のボタンを無効にする", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.resetAllMocks();
  });

  function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  }

  // 醤油（wantToBuy=false）と味噌（wantToBuy=true）。味噌のトグルを押して保留させる。
  async function renderAndToggleMiso({ simple }: { simple: boolean }) {
    const { fetchStockItems, updateStockItem } = await import("@/lib/api");
    vi.mocked(fetchStockItems).mockResolvedValue(mockItems);
    const pending = deferred<(typeof mockItems)[number]>();
    vi.mocked(updateStockItem).mockReturnValue(pending.promise);
    const user = userEvent.setup();
    render(<StockItemsClient initialItems={null} renderedAt={Date.now()} />);
    await screen.findByText("醤油");
    if (simple) {
      await user.click(screen.getByRole("switch", { name: "表示モード" }));
    }
    const misoToggle = () =>
      within(screen.getByRole("article", { name: "味噌" })).getByRole(
        "button",
        { name: "want to buy" },
      );
    await user.click(misoToggle());
    await waitFor(() => expect(updateStockItem).toHaveBeenCalledTimes(1));
    return { user, pending, misoToggle, updateStockItem };
  }

  const shoyuButton = (name: string) =>
    within(screen.getByRole("article", { name: "醤油" })).getByRole("button", {
      name,
    });
  const misoButton = (name: string) =>
    within(screen.getByRole("article", { name: "味噌" })).getByRole("button", {
      name,
    });

  it("保留中は味噌のトグルと削除だけが無効で、完了（成功）後は確定した値に従って戻る", async () => {
    const { pending, misoToggle } = await renderAndToggleMiso({
      simple: false,
    });

    expect(misoToggle()).toHaveAttribute("aria-pressed", "false");
    expect(misoToggle()).toHaveAttribute("aria-disabled", "true");
    expect(misoButton("削除")).toBeDisabled();
    expect(shoyuButton("want to buy")).not.toHaveAttribute(
      "aria-disabled",
      "true",
    );
    expect(shoyuButton("削除")).toBeEnabled();

    await act(async () => {
      pending.resolve({ ...mockItems[1], wantToBuy: false });
    });

    await waitFor(() =>
      expect(misoToggle()).not.toHaveAttribute("aria-disabled", "true"),
    );
    expect(misoToggle()).toHaveAttribute("aria-pressed", "false");
    expect(misoButton("削除")).toBeEnabled();
  });

  it("失敗すると、トグルは有効に戻り、aria-pressed は元の値で、削除は無効のまま", async () => {
    const { pending, misoToggle } = await renderAndToggleMiso({
      simple: false,
    });

    await act(async () => {
      pending.reject(new Error("HTTP 500"));
    });

    await waitFor(() =>
      expect(misoToggle()).not.toHaveAttribute("aria-disabled", "true"),
    );
    expect(misoToggle()).toHaveAttribute("aria-pressed", "true");
    expect(misoButton("削除")).toBeDisabled();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "買いたいの切り替えに失敗しました",
    );
  });

  it("シンプル表示でも、保留中は味噌のトグルだけが無効で、完了後に戻る", async () => {
    const { pending, misoToggle } = await renderAndToggleMiso({ simple: true });

    expect(misoToggle()).toHaveAttribute("aria-pressed", "false");
    expect(misoToggle()).toHaveAttribute("aria-disabled", "true");
    expect(shoyuButton("want to buy")).not.toHaveAttribute(
      "aria-disabled",
      "true",
    );

    await act(async () => {
      pending.resolve({ ...mockItems[1], wantToBuy: false });
    });
    await waitFor(() =>
      expect(misoToggle()).not.toHaveAttribute("aria-disabled", "true"),
    );
  });

  it("保留中のトグルはフォーカスを保ち、押しても PATCH は増えない", async () => {
    const { user, misoToggle, updateStockItem } = await renderAndToggleMiso({
      simple: false,
    });

    misoToggle().focus();
    expect(misoToggle()).toHaveFocus();
    await user.keyboard("{Enter}");
    await user.click(misoToggle());

    expect(misoToggle()).toHaveFocus();
    expect(updateStockItem).toHaveBeenCalledTimes(1);
    expect(misoToggle()).toHaveAttribute("aria-pressed", "false");
  });

  it("「買いたい」を外した直後の削除は、保留中は確認ダイアログが開かず、完了後は削除できる", async () => {
    const { deleteStockItem } = await import("@/lib/api");
    vi.mocked(deleteStockItem).mockResolvedValue(undefined);
    const { user, pending } = await renderAndToggleMiso({ simple: false });

    await user.click(misoButton("削除"));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(deleteStockItem).not.toHaveBeenCalled();

    await act(async () => {
      pending.resolve({ ...mockItems[1], wantToBuy: false });
    });
    await waitFor(() => expect(misoButton("削除")).toBeEnabled());

    await user.click(misoButton("削除"));
    await user.click(await screen.findByRole("button", { name: "確認" }));

    await waitFor(() => expect(deleteStockItem).toHaveBeenCalledTimes(1));
    expect(deleteStockItem).toHaveBeenCalledWith("2", "test-token", "group-1");
    await waitFor(() =>
      expect(
        screen.queryByRole("article", { name: "味噌" }),
      ).not.toBeInTheDocument(),
    );
  });

  // Issue #413: 保留中に Realtime の取り直しが押す前の値を運んできても、
  // aria-pressed は押した後の値のまま（S-6）。
  it("保留中に Realtime の取り直しが届いても、aria-pressed は押した後の値のまま", async () => {
    const { fetchStockItems } = await import("@/lib/api");
    let captureOnChange: (() => void) | undefined;
    vi.mocked(useStockItemsRealtime).mockImplementation((cb) => {
      captureOnChange = cb;
    });
    const { pending, misoToggle } = await renderAndToggleMiso({
      simple: false,
    });

    // 味噌は wantToBuy: true のまま（押す前の値）で、醤油の名前が変わった一覧
    vi.mocked(fetchStockItems).mockResolvedValue([
      { ...mockItems[0], name: "濃口醤油" },
      mockItems[1],
    ]);
    await act(async () => {
      captureOnChange?.();
    });
    await screen.findByText("濃口醤油");

    expect(misoToggle()).toHaveAttribute("aria-pressed", "false");
    expect(misoToggle()).toHaveAttribute("aria-disabled", "true");
    expect(misoButton("削除")).toBeDisabled();

    await act(async () => {
      pending.resolve({ ...mockItems[1], wantToBuy: false });
    });
    await waitFor(() =>
      expect(misoToggle()).not.toHaveAttribute("aria-disabled", "true"),
    );
    expect(misoToggle()).toHaveAttribute("aria-pressed", "false");
    expect(misoButton("削除")).toBeEnabled();
  });

  it("保留中に味噌の編集を保存しても、味噌のトグルは押した後の値のまま（Issue #424）", async () => {
    const { user, pending, updateStockItem } = await renderAndToggleMiso({
      simple: false,
    });
    // 編集の応答の味噌は wantToBuy: true（押す前の値）のまま、名前だけ変わっている
    vi.mocked(updateStockItem).mockResolvedValueOnce({
      ...mockItems[1],
      name: "合わせ味噌",
    });

    await user.click(screen.getByRole("button", { name: /味噌/ }));
    await user.clear(screen.getByLabelText("名前"));
    await user.type(screen.getByLabelText("名前"), "合わせ味噌");
    await user.click(screen.getByRole("button", { name: "保存" }));

    const renamedToggle = () =>
      within(screen.getByRole("article", { name: "合わせ味噌" })).getByRole(
        "button",
        { name: "want to buy" },
      );
    await waitFor(() => expect(renamedToggle()).toBeInTheDocument());
    expect(renamedToggle()).toHaveAttribute("aria-pressed", "false");
    expect(renamedToggle()).toHaveAttribute("aria-disabled", "true");

    await act(async () => {
      pending.resolve({
        ...mockItems[1],
        name: "合わせ味噌",
        wantToBuy: false,
      });
    });
    await waitFor(() =>
      expect(renamedToggle()).not.toHaveAttribute("aria-disabled", "true"),
    );
    expect(renamedToggle()).toHaveAttribute("aria-pressed", "false");
  });
});
