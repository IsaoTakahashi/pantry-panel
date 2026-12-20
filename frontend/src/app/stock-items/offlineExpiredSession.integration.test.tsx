import { AuthRetryableFetchError } from "@supabase/supabase-js";
import { act, render, screen, waitFor } from "@testing-library/react";
import type React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import StockItemsClient from "@/app/stock-items/StockItemsClient";
import { AuthProvider } from "@/contexts/AuthContext";
import { fetchStockItems } from "@/lib/api";
import { fetchMyGroups } from "@/lib/authApi";
import { getSupabaseClient, refreshAccessToken } from "@/lib/supabaseClient";
import type { StockItem } from "@/types/stockItem";

// Issue #374: アクセストークンの期限が切れたセッションを保存した端末で、圏外の
// まま保存済みの /stock-items を開いたとき、本物の AuthProvider・AuthGuard・
// StockItemsClient を通して、保存済みの一覧と古さの印が出ること、通信が戻ったら
// トークンの更新をやり直すことを確かめる。
//
// auth-js 2.120.0 の getSession() は、保存したセッションの期限が切れていて更新が
// 通信エラーで失敗すると、保存したセッションを残したまま
// { session: null, error: AuthRetryableFetchError } を返し、INITIAL_SESSION も
// null で届く。ここではその形をそのまま与える。

vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  fetchStockItems: vi.fn(),
}));
vi.mock("@/lib/authApi", () => ({ fetchMyGroups: vi.fn() }));
vi.mock("@/lib/useStockItemsRealtime");
vi.mock("@/lib/supabaseClient", () => ({
  getSupabaseClient: vi.fn(),
  refreshAccessToken: vi.fn(),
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

const { mockPush, mockReplace } = vi.hoisted(() => ({
  mockPush: vi.fn(),
  mockReplace: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockPush, replace: mockReplace }),
}));

type AuthCallback = (event: string, session: unknown) => void;

const LOGIN_REQUIRED = /ログインが必要です/;
const refreshedSession = { access_token: "tok-refreshed", user: { id: "u1" } };
const g1 = { groupId: "g1", name: "我が家", role: "owner" as const };

function stockItem(id: string, name: string): StockItem {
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

const savedItem = stockItem("1", "醤油");
const latestItem = stockItem("2", "味噌");

function staleBadge(): HTMLElement | null {
  return (
    screen
      .queryAllByRole("status")
      .find((el) => /(たった今|分前|時間前|日前)/.test(el.textContent ?? "")) ??
    null
  );
}

let authCallback: AuthCallback | null;
let mockGetSession: ReturnType<typeof vi.fn>;

function emitAuth(event: string, session: unknown) {
  if (!authCallback) throw new Error("onAuthStateChange が購読されていない");
  authCallback(event, session);
}

const flush = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
  });

// 保存済みの HTML から開いたときと同じ props（SSR が cookie から読んだ推測
// グループ、保存済みの一覧、5 分前の描画時刻）で描画する。
function renderSavedPage() {
  return render(
    <AuthProvider initialAuthenticated initialGroupId="g1">
      <StockItemsClient
        initialItems={[savedItem]}
        renderedAt={Date.now() - 5 * 60_000}
      />
    </AuthProvider>,
  );
}

// 起動を最後まで進める: getSession の解決、INITIAL_SESSION(null) の到着。
async function launchOfflineWithExpiredToken(
  order: "getSession-first" | "initial-session-first" = "getSession-first",
) {
  renderSavedPage();
  await waitFor(() => {
    expect(mockGetSession).toHaveBeenCalled();
    expect(authCallback).not.toBeNull();
  });
  if (order === "initial-session-first") {
    act(() => emitAuth("INITIAL_SESSION", null));
    await flush();
  } else {
    await flush();
    act(() => emitAuth("INITIAL_SESSION", null));
  }
  await flush();
}

function expectSavedListShown() {
  expect(screen.queryByText(LOGIN_REQUIRED)).not.toBeInTheDocument();
  expect(screen.getByText("醤油")).toBeInTheDocument();
  expect(staleBadge()).not.toBeNull();
  expect(mockPush).not.toHaveBeenCalled();
}

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon-key");
  authCallback = null;
  mockGetSession = vi.fn().mockResolvedValue({
    data: { session: null },
    error: new AuthRetryableFetchError("Failed to fetch", 0),
  });
  vi.mocked(getSupabaseClient).mockResolvedValue({
    auth: {
      getSession: mockGetSession,
      onAuthStateChange: vi.fn((cb: AuthCallback) => {
        authCallback = cb;
        return { data: { subscription: { unsubscribe: vi.fn() } } };
      }),
      refreshSession: vi.fn().mockResolvedValue({ data: {}, error: null }),
      signOut: vi.fn().mockResolvedValue({ error: null }),
    },
  } as never);
  vi.mocked(fetchMyGroups).mockResolvedValue([g1]);
  vi.mocked(fetchStockItems).mockResolvedValue([latestItem]);
  localStorage.clear();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe("期限切れのトークンで圏外から開いたとき（AuthProvider + AuthGuard + StockItemsClient）", () => {
  it("「ログインが必要です」を出さず、保存済みの一覧と古さの印を出し、/no-group へ移らない", async () => {
    await launchOfflineWithExpiredToken();

    expectSavedListShown();
    // トークンが無い間は在庫も所属も取りに行かない（D5）
    expect(fetchStockItems).not.toHaveBeenCalled();
  });

  it("INITIAL_SESSION(null) が getSession の解決より先に届いても、途中でログインが必要な表示を出さず、保存済みの一覧を出す", async () => {
    let resolveGetSession: (v: unknown) => void = () => {};
    mockGetSession.mockReturnValue(
      new Promise((resolve) => {
        resolveGetSession = resolve;
      }),
    );
    renderSavedPage();
    await waitFor(() => {
      expect(mockGetSession).toHaveBeenCalled();
      expect(authCallback).not.toBeNull();
    });

    act(() => emitAuth("INITIAL_SESSION", null));
    await flush();
    // getSession の結果が出る前の途中状態
    expect(screen.queryByText(LOGIN_REQUIRED)).not.toBeInTheDocument();

    await act(async () => {
      resolveGetSession({
        data: { session: null },
        error: new AuthRetryableFetchError("Failed to fetch", 0),
      });
    });
    await flush();

    expectSavedListShown();
  });

  it("未確認の間に SIGNED_OUT が届いたら、ログインが必要な表示になる", async () => {
    await launchOfflineWithExpiredToken();
    expectSavedListShown();

    act(() => emitAuth("SIGNED_OUT", null));
    await flush();

    expect(screen.getByText(LOGIN_REQUIRED)).toBeInTheDocument();
    expect(screen.queryByText("醤油")).not.toBeInTheDocument();
  });

  it("更新が通ったのに TOKEN_REFRESHED が届かないときは、保存されたセッションを読み直して通常の一覧に戻る", async () => {
    vi.mocked(refreshAccessToken).mockResolvedValue({
      kind: "refreshed",
      token: refreshedSession.access_token,
    });
    await launchOfflineWithExpiredToken();
    mockGetSession.mockResolvedValue({
      data: { session: refreshedSession },
      error: null,
    });

    act(() => {
      window.dispatchEvent(new Event("online"));
    });

    await waitFor(() => {
      expect(screen.getByText("味噌")).toBeInTheDocument();
    });
    expect(fetchMyGroups).toHaveBeenCalledWith(refreshedSession.access_token);
    expect(staleBadge()).toBeNull();
    expect(screen.queryByText(LOGIN_REQUIRED)).not.toBeInTheDocument();
    expect(mockPush).not.toHaveBeenCalled();
  });

  it.each([
    [
      "online",
      () => {
        window.dispatchEvent(new Event("online"));
      },
    ],
    [
      "visibilitychange",
      () => {
        document.dispatchEvent(new Event("visibilitychange"));
      },
    ],
  ])(
    "%s でトークンの更新が通ると、所属と在庫を取り直して最新に置き換え、印が消える",
    async (_label, dispatch) => {
      vi.mocked(refreshAccessToken).mockImplementation(async () => {
        // 本物の更新が通ると auth-js が TOKEN_REFRESHED を出す
        emitAuth("TOKEN_REFRESHED", refreshedSession);
        return { kind: "refreshed", token: refreshedSession.access_token };
      });
      await launchOfflineWithExpiredToken();

      act(dispatch);

      await waitFor(() => {
        expect(screen.getByText("味噌")).toBeInTheDocument();
      });
      expect(refreshAccessToken).toHaveBeenCalled();
      expect(fetchMyGroups).toHaveBeenCalledWith(refreshedSession.access_token);
      expect(screen.queryByText("醤油")).not.toBeInTheDocument();
      expect(staleBadge()).toBeNull();
      expect(screen.queryByText(LOGIN_REQUIRED)).not.toBeInTheDocument();
      expect(mockPush).not.toHaveBeenCalled();
    },
  );

  it("通信が戻ってトークンの更新が拒否されたら、ログインが必要な表示になる", async () => {
    vi.mocked(refreshAccessToken).mockResolvedValue({ kind: "denied" });
    await launchOfflineWithExpiredToken();

    act(() => {
      window.dispatchEvent(new Event("online"));
    });

    await waitFor(() => {
      expect(screen.getByText(LOGIN_REQUIRED)).toBeInTheDocument();
    });
    expect(refreshAccessToken).toHaveBeenCalled();
    expect(screen.queryByText("醤油")).not.toBeInTheDocument();
  });

  it("画面が表示に戻っても更新がまだ通信エラーなら、保存済みの一覧と印を出したまま待つ", async () => {
    vi.mocked(refreshAccessToken).mockResolvedValue({ kind: "offline" });
    await launchOfflineWithExpiredToken();

    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await flush();

    expect(refreshAccessToken).toHaveBeenCalledTimes(1);
    expectSavedListShown();
    expect(fetchStockItems).not.toHaveBeenCalled();
  });
});

describe("保存したセッションがないとき（回帰の確認）", () => {
  it("今までどおりログインが必要な表示になり、更新のやり直しもしない", async () => {
    mockGetSession.mockResolvedValue({ data: { session: null }, error: null });
    await launchOfflineWithExpiredToken();

    expect(screen.getByText(LOGIN_REQUIRED)).toBeInTheDocument();
    expect(screen.queryByText("醤油")).not.toBeInTheDocument();

    act(() => {
      window.dispatchEvent(new Event("online"));
    });
    await flush();
    expect(refreshAccessToken).not.toHaveBeenCalled();
  });
});
