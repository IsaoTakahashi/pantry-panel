import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import StockItemsClient from "@/app/stock-items/StockItemsClient";
import { fetchStockItems, HttpError, updateStockItem } from "@/lib/api";
import { refreshAccessToken } from "@/lib/supabaseClient";
import { useStockItemsRealtime } from "@/lib/useStockItemsRealtime";
import {
  createFakeCacheStorageWithSavedStockItems,
  type FakeCacheStorage,
} from "@/test-utils/fakeCacheStorage";
import type { StockItem } from "@/types/stockItem";

// Issue #360: 保存済みの古い在庫一覧を表示したときの印・最新への差し替え・
// 拒否時の破棄を、ユーザーが画面で見る形で確かめる。
//
// 画面の手がかり（実装はこれを満たすこと）:
// - 印のバッジ: role="status" の要素で、経過時間の文言（「5分前」など）を含む
// - 読み込みバー: role="progressbar"
// - 一覧の減光: 在庫カードの祖先に aria-busy="true"（減光は見た目、aria-busy は
//   支援技術向けに「更新中」を伝える同じ状態）
// - 保存してよい一覧の目印: data-stock-snapshot-at="<renderedAt>"

// HttpError の status を本物のまま使うため、api は部分モックにする。
vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  fetchStockItems: vi.fn(),
  createStockItem: vi.fn(),
  updateStockItem: vi.fn(),
  deleteStockItem: vi.fn(),
}));
vi.mock("@/lib/useStockItemsRealtime");
vi.mock("@/lib/supabaseClient", () => ({
  refreshAccessToken: vi.fn(),
  getSupabaseClient: vi.fn(),
  peekSupabaseClient: vi.fn(),
}));
vi.mock("framer-motion", () => {
  const div = ({
    children,
    initial: _i,
    animate: _a,
    exit: _e,
    transition: _t,
    layout: _l,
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

const { mockSignOut, mockPush, mockReplace, mockRefreshGroup, authOverrides } =
  vi.hoisted(() => ({
    mockSignOut: vi.fn(),
    mockPush: vi.fn(),
    mockReplace: vi.fn(),
    mockRefreshGroup: vi.fn(),
    authOverrides: {} as Record<string, unknown>,
  }));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockPush, replace: mockReplace }),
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
    loading: false,
    signInWithGoogle: vi.fn(),
    signOut: mockSignOut,
    refreshGroup: mockRefreshGroup,
    switchGroup: vi.fn(),
    ...authOverrides,
  }),
}));

function item(id: string, name: string): StockItem {
  return {
    id,
    name,
    category: "調味料",
    imageUrl: null,
    sourceUrl: null,
    wantToBuy: false,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    sortedAt: "2026-01-01T00:00:00Z",
  };
}

const cachedItems = [item("1", "醤油"), item("2", "味噌")];
const latestItems = [item("1", "醤油"), item("3", "砂糖")];

const FIVE_MINUTES = 5 * 60_000;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function renderCached(renderedAt: number, initialItems = cachedItems) {
  // renderedAt は Issue #360 で StockItemsClient に追加する prop。
  return render(
    <StockItemsClient initialItems={initialItems} renderedAt={renderedAt} />,
  );
}

function staleBadge(): HTMLElement | null {
  return (
    screen
      .queryAllByRole("status")
      .find((el) => /(たった今|分前|時間前|日前)/.test(el.textContent ?? "")) ??
    null
  );
}

function cardIsDimmed(name: string): boolean {
  const card = screen.getByRole("article", { name });
  return card.closest('[aria-busy="true"]') !== null;
}

function navigatedTo(path: string): boolean {
  return [...mockPush.mock.calls, ...mockReplace.mock.calls].some(
    ([to]) => to === path,
  );
}

let storage: FakeCacheStorage;

beforeEach(async () => {
  storage = await createFakeCacheStorageWithSavedStockItems();
  vi.stubGlobal("caches", storage);
});

afterEach(() => {
  for (const key of Object.keys(authOverrides)) delete authOverrides[key];
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("StockItemsClient: 保存した一覧の目印", () => {
  it("在庫が描画された一覧には、描画時刻つきの目印が付く", () => {
    const renderedAt = Date.now();
    const { container } = renderCached(renderedAt);

    expect(
      container.querySelector(`[data-stock-snapshot-at="${renderedAt}"]`),
    ).not.toBeNull();
  });

  it("初期在庫なしで描画された画面には目印が付かない（保存させない）", () => {
    vi.mocked(fetchStockItems).mockReturnValue(new Promise(() => {}));
    const { container } = render(
      <StockItemsClient initialItems={null} renderedAt={Date.now()} />,
    );

    expect(container.querySelector("[data-stock-snapshot-at]")).toBeNull();
  });
});

describe("StockItemsClient: 古い在庫を表示している間の印", () => {
  it("保存済みの古い一覧を表示すると、経過時間つきのバッジ・読み込みバー・減光が出る", async () => {
    vi.mocked(fetchStockItems).mockReturnValue(new Promise(() => {}));
    renderCached(Date.now() - FIVE_MINUTES);

    expect(screen.getByText("醤油")).toBeInTheDocument();
    await waitFor(() => {
      expect(staleBadge()).not.toBeNull();
    });
    expect(staleBadge()?.textContent).toContain("5分前");
    expect(screen.getByRole("progressbar")).toBeInTheDocument();
    expect(cardIsDimmed("醤油")).toBe(true);
  });

  it("ネットワークから届いた描画直後の一覧には、バッジ・読み込みバー・減光のどれも出ず、取り直しもしない", async () => {
    renderCached(Date.now());

    // mount 後の effect が走りきるのを待つ
    await act(async () => {});
    expect(screen.getByText("醤油")).toBeInTheDocument();
    expect(staleBadge()).toBeNull();
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(cardIsDimmed("醤油")).toBe(false);
    expect(fetchStockItems).not.toHaveBeenCalled();
  });

  it("古い一覧の表示中も、買う予定の切り替えは受け付けられる", async () => {
    vi.mocked(fetchStockItems).mockReturnValue(new Promise(() => {}));
    vi.mocked(updateStockItem).mockResolvedValue(cachedItems[0]);
    const user = userEvent.setup();
    renderCached(Date.now() - FIVE_MINUTES);

    await waitFor(() => {
      expect(staleBadge()).not.toBeNull();
    });
    const card = screen.getByRole("article", { name: "醤油" });
    await user.click(within(card).getByRole("button", { name: "want to buy" }));

    expect(updateStockItem).toHaveBeenCalledWith(
      "1",
      { wantToBuy: true },
      "test-token",
      "group-1",
    );
  });
});

describe("StockItemsClient: 古い在庫を表示したら最新を取得して差し替える", () => {
  it("Realtime の接続が完了していなくても、表示直後に在庫一覧の取得を始める", async () => {
    vi.mocked(fetchStockItems).mockReturnValue(new Promise(() => {}));
    renderCached(Date.now() - FIVE_MINUTES);

    // useStockItemsRealtime はモックで、SUBSCRIBED は一度も来ない
    await waitFor(() => {
      expect(fetchStockItems).toHaveBeenCalledWith("test-token", "group-1");
    });
  });

  it("最新が届くと一覧が置き換わり、バッジ・読み込みバー・減光が消える", async () => {
    const latest = deferred<StockItem[]>();
    vi.mocked(fetchStockItems).mockReturnValue(latest.promise);
    renderCached(Date.now() - FIVE_MINUTES);
    await waitFor(() => {
      expect(staleBadge()).not.toBeNull();
    });

    await act(async () => {
      latest.resolve(latestItems);
    });

    await waitFor(() => {
      expect(screen.getByText("砂糖")).toBeInTheDocument();
    });
    expect(screen.queryByText("味噌")).toBeNull();
    expect(staleBadge()).toBeNull();
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(cardIsDimmed("砂糖")).toBe(false);
  });

  it("表示直後の取得と Realtime の再取得の応答が逆順に届いても、後に始めた取得の結果が残る", async () => {
    const first = deferred<StockItem[]>();
    const second = deferred<StockItem[]>();
    vi.mocked(fetchStockItems)
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    renderCached(Date.now() - FIVE_MINUTES);
    await waitFor(() => {
      expect(fetchStockItems).toHaveBeenCalledTimes(1);
    });

    // Realtime の SUBSCRIBED による再取得（後から始まる取得）
    const onChange = vi.mocked(useStockItemsRealtime).mock.calls.at(-1)?.[0];
    act(() => {
      onChange?.();
    });
    expect(fetchStockItems).toHaveBeenCalledTimes(2);

    await act(async () => {
      second.resolve(latestItems);
    });
    await act(async () => {
      first.resolve(cachedItems);
    });

    expect(screen.getByText("砂糖")).toBeInTheDocument();
    expect(screen.queryByText("味噌")).toBeNull();
  });
});

describe("StockItemsClient: 圏外で最新を取得できない間", () => {
  it("取得がネットワークエラーで失敗しても、保存済みの一覧と印が残り、ページ全体のエラーにならない", async () => {
    const latest = deferred<StockItem[]>();
    vi.mocked(fetchStockItems).mockReturnValue(latest.promise);
    renderCached(Date.now() - FIVE_MINUTES);
    await waitFor(() => {
      expect(staleBadge()).not.toBeNull();
    });

    await act(async () => {
      latest.reject(new TypeError("Failed to fetch"));
    });

    expect(screen.getByText("醤油")).toBeInTheDocument();
    expect(screen.getByText("味噌")).toBeInTheDocument();
    expect(staleBadge()).not.toBeNull();
    expect(screen.queryByText("商品を取得できませんでした")).toBeNull();
    expect(storage.hasEntry("pantry-stock-items-page", "/stock-items")).toBe(
      true,
    );
    expect(mockSignOut).not.toHaveBeenCalled();
    expect(mockPush).not.toHaveBeenCalled();
    expect(mockReplace).not.toHaveBeenCalled();
  });
});

describe("StockItemsClient: 最新の取得が拒否されたとき", () => {
  it("403 では保存済みの一覧を消すだけで、画面は移さない（グループなし画面への移動は AuthGuard に任せる）", async () => {
    vi.mocked(fetchStockItems).mockRejectedValue(new HttpError(403));
    renderCached(Date.now() - FIVE_MINUTES);

    await waitFor(() => {
      expect(storage.hasEntry("pantry-stock-items-page", "/stock-items")).toBe(
        false,
      );
    });
    expect(navigatedTo("/no-group")).toBe(false);
    expect(mockPush).not.toHaveBeenCalled();
    expect(mockReplace).not.toHaveBeenCalled();
    expect(mockSignOut).not.toHaveBeenCalled();
  });

  it("403 では印も消え、所属を取り直す（未確定の間に届いた拒否を行き止まりにしない）", async () => {
    vi.mocked(fetchStockItems).mockRejectedValue(new HttpError(403));
    renderCached(Date.now() - FIVE_MINUTES);

    await waitFor(() => {
      expect(mockRefreshGroup).toHaveBeenCalledTimes(1);
    });
    expect(staleBadge()).toBeNull();
  });

  it("401 では印も消える", async () => {
    vi.mocked(fetchStockItems).mockRejectedValue(new HttpError(401));
    vi.mocked(refreshAccessToken).mockResolvedValue({
      kind: "refreshed",
      token: "token-2",
    });
    renderCached(Date.now() - FIVE_MINUTES);

    await waitFor(() => {
      expect(mockSignOut).toHaveBeenCalledTimes(1);
    });
    expect(staleBadge()).toBeNull();
    expect(mockRefreshGroup).not.toHaveBeenCalled();
  });

  it("所属が未確定の間の最初の取得（保存済みの一覧なし）が 403 でも、所属を取り直す", async () => {
    Object.assign(authOverrides, { group: null, groupsUnconfirmed: true });
    vi.mocked(fetchStockItems).mockRejectedValue(new HttpError(403));
    render(<StockItemsClient initialItems={null} renderedAt={Date.now()} />);

    await waitFor(() => {
      expect(mockRefreshGroup).toHaveBeenCalledTimes(1);
    });
  });

  it("認証が失効して 401 になり、トークンを更新しても 401 なら、保存済みの一覧を消してサインアウトする", async () => {
    vi.mocked(fetchStockItems).mockRejectedValue(new HttpError(401));
    vi.mocked(refreshAccessToken).mockResolvedValue({
      kind: "refreshed",
      token: "token-2",
    });
    renderCached(Date.now() - FIVE_MINUTES);

    await waitFor(() => {
      expect(mockSignOut).toHaveBeenCalledTimes(1);
    });
    expect(storage.hasEntry("pantry-stock-items-page", "/stock-items")).toBe(
      false,
    );
  });

  it("更新すれば通る 401 ではサインアウトせず、一覧が最新に置き換わり印が消える", async () => {
    vi.mocked(fetchStockItems)
      .mockRejectedValueOnce(new HttpError(401))
      .mockResolvedValueOnce(latestItems);
    vi.mocked(refreshAccessToken).mockResolvedValue({
      kind: "refreshed",
      token: "token-2",
    });
    renderCached(Date.now() - FIVE_MINUTES);

    await waitFor(() => {
      expect(screen.getByText("砂糖")).toBeInTheDocument();
    });
    expect(staleBadge()).toBeNull();
    expect(mockSignOut).not.toHaveBeenCalled();
    expect(storage.hasEntry("pantry-stock-items-page", "/stock-items")).toBe(
      true,
    );
  });
});
