import { render, screen, waitFor } from "@testing-library/react";
import type React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import StockItemsClient from "@/app/stock-items/StockItemsClient";
import { AuthProvider } from "@/contexts/AuthContext";
import { fetchStockItems, HttpError } from "@/lib/api";
import { fetchMyGroups } from "@/lib/authApi";
import { getSupabaseClient } from "@/lib/supabaseClient";
import type { StockItem } from "@/types/stockItem";

// 圏外で保存済みの一覧から起動したとき、本物の AuthProvider・AuthGuard・
// StockItemsClient を通して、所属グループの取得失敗が /no-group への移動に
// ならないこと、拒否されたら所属を取り直して /no-group へ移ることを確かめる。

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

const session = { access_token: "tok", user: { id: "u1" } };
const item: StockItem = {
  id: "1",
  name: "醤油",
  category: "調味料",
  imageUrl: null,
  sourceUrl: null,
  wantToBuy: false,
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
  sortedAt: "2026-01-01T00:00:00Z",
};

function staleBadge(): HTMLElement | null {
  return (
    screen
      .queryAllByRole("status")
      .find((el) => /(たった今|分前|時間前|日前)/.test(el.textContent ?? "")) ??
    null
  );
}

function renderOffline() {
  return render(
    <AuthProvider initialAuthenticated initialGroupId="g1">
      <StockItemsClient
        initialItems={[item]}
        renderedAt={Date.now() - 5 * 60_000}
      />
    </AuthProvider>,
  );
}

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon-key");
  vi.mocked(getSupabaseClient).mockResolvedValue({
    auth: {
      getSession: vi.fn().mockResolvedValue({ data: { session } }),
      onAuthStateChange: vi.fn().mockReturnValue({
        data: { subscription: { unsubscribe: vi.fn() } },
      }),
      refreshSession: vi.fn(),
      signOut: vi.fn().mockResolvedValue({ error: null }),
    },
  } as never);
  vi.mocked(fetchMyGroups).mockRejectedValue(new TypeError("Failed to fetch"));
  localStorage.clear();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe("圏外で所属グループを取得できないとき（AuthProvider + AuthGuard + StockItemsClient）", () => {
  it("一覧と印を残し、/no-group へ移らない", async () => {
    vi.mocked(fetchStockItems).mockRejectedValue(
      new TypeError("Failed to fetch"),
    );
    renderOffline();

    await waitFor(() => {
      expect(fetchMyGroups).toHaveBeenCalled();
      expect(fetchStockItems).toHaveBeenCalled();
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.getByText("醤油")).toBeInTheDocument();
    expect(staleBadge()).not.toBeNull();
    expect(mockPush).not.toHaveBeenCalled();
  });

  it("在庫が 403 で拒否されたら所属を取り直し、所属なしなら /no-group へ移る", async () => {
    vi.mocked(fetchStockItems).mockRejectedValue(new HttpError(403));
    vi.mocked(fetchMyGroups)
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValue([]);
    renderOffline();

    await waitFor(() => {
      expect(mockPush).toHaveBeenCalledWith("/no-group");
    });
  });
});
