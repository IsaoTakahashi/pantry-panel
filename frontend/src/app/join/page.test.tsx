import { render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { acceptInvitation } from "@/lib/authApi";
import {
  createFakeCacheStorageWithSavedStockItems,
  type FakeCacheStorage,
} from "@/test-utils/fakeCacheStorage";
import JoinPage from "./page";

const { mockPush } = vi.hoisted(() => ({ mockPush: vi.fn() }));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockPush }),
  useSearchParams: () => new URLSearchParams("token=invite-token"),
}));
vi.mock("@/lib/authApi");
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({
    session: { access_token: "tok" },
    loading: false,
    signInWithGoogle: vi.fn(),
  }),
}));

let storage: FakeCacheStorage;

beforeEach(async () => {
  storage = await createFakeCacheStorageWithSavedStockItems();
  vi.stubGlobal("caches", storage);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("JoinPage: 別のグループへ参加したとき", () => {
  it("参加に成功したら、前のグループの保存済みの在庫一覧を消してから在庫一覧へ移る", async () => {
    vi.mocked(acceptInvitation).mockResolvedValue(undefined as never);

    render(<JoinPage />);

    await waitFor(() => {
      expect(mockPush).toHaveBeenCalledWith("/stock-items");
    });
    expect(storage.hasEntry("pantry-stock-items-page", "/stock-items")).toBe(
      false,
    );
  });

  it("参加に失敗したら、保存済みの在庫一覧は消さない", async () => {
    vi.mocked(acceptInvitation).mockRejectedValue(new Error("HTTP 410"));

    const { findByText } = render(<JoinPage />);

    await findByText(/期限切れ/);
    expect(storage.hasEntry("pantry-stock-items-page", "/stock-items")).toBe(
      true,
    );
  });
});
