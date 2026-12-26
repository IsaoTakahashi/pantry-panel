import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type React from "react";
import { describe, expect, it, vi } from "vitest";
import type { StockItem } from "@/types/stockItem";
import EditItemModal from "./EditItemModal";

vi.mock("framer-motion", () => ({
  AnimatePresence: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
  m: {
    div: ({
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
    ),
  },
  useDragControls: () => ({ start: vi.fn() }),
}));

const originalItem: StockItem = {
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

const secondItem: StockItem = {
  id: "2",
  name: "Second Item",
  category: "その他",
  imageUrl: null,
  sourceUrl: null,
  wantToBuy: false,
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
  sortedAt: "2026-01-01T00:00:00Z",
};

const failures: [string, unknown, RegExp | null][] = [
  ["HTTP 500", new Error("HTTP 500"), /HTTP 500/],
  ["Failed to fetch", new TypeError("Failed to fetch"), /Failed to fetch/],
  [
    "TimeoutError",
    new DOMException("signal timed out", "TimeoutError"),
    /signal timed out/,
  ],
  ["message が空", new Error(""), null],
  ["Error でない値", undefined, null],
];

describe("EditItemModal", () => {
  it("isOpen=falseのとき何も表示しない", () => {
    render(
      <EditItemModal
        item={null}
        isOpen={false}
        onClose={vi.fn()}
        onSave={vi.fn()}
      />,
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("isOpen=true のとき対象商品の名前・カテゴリと、送信ボタンが表示される", () => {
    render(
      <EditItemModal
        item={originalItem}
        isOpen={true}
        onClose={vi.fn()}
        onSave={vi.fn()}
      />,
    );
    expect(screen.getByLabelText("名前")).toHaveValue(originalItem.name);
    expect(screen.getByLabelText("カテゴリ")).toHaveValue(
      originalItem.category,
    );
    expect(screen.getByRole("button", { name: "保存" })).toBeEnabled();
  });

  it("名前が空のとき送信ボタンが disabled", async () => {
    const user = userEvent.setup();
    render(
      <EditItemModal
        item={originalItem}
        isOpen={true}
        onClose={vi.fn()}
        onSave={vi.fn()}
      />,
    );
    await user.clear(screen.getByLabelText("名前"));
    expect(screen.getByRole("button", { name: "保存" })).toBeDisabled();
  });

  it("送信成功で onSave が呼ばれ onClose が呼ばれる", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn().mockResolvedValue(undefined);
    const onClose = vi.fn();
    render(
      <EditItemModal
        item={originalItem}
        isOpen={true}
        onClose={onClose}
        onSave={onSave}
      />,
    );
    await user.clear(screen.getByLabelText("名前"));
    await user.type(screen.getByLabelText("名前"), "味噌");
    await user.selectOptions(screen.getByLabelText("カテゴリ"), "その他");
    await user.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => {
      expect(onSave).toHaveBeenCalledWith("味噌", "その他");
      expect(onClose).toHaveBeenCalled();
    });
  });

  it("未変更でも保存ができる", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn().mockResolvedValue(undefined);
    const onClose = vi.fn();
    render(
      <EditItemModal
        item={originalItem}
        isOpen={true}
        onClose={onClose}
        onSave={onSave}
      />,
    );
    await user.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => {
      expect(onSave).toHaveBeenCalledWith("醤油", "調味料");
      expect(onClose).toHaveBeenCalled();
    });
  });

  it("重複エラーでエラーメッセージが表示される", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn().mockRejectedValue(new Error("HTTP 409"));
    render(
      <EditItemModal
        item={originalItem}
        isOpen={true}
        onClose={vi.fn()}
        onSave={onSave}
      />,
    );
    await user.type(screen.getByLabelText("名前"), "醤油");
    await user.selectOptions(screen.getByLabelText("カテゴリ"), "調味料");
    await user.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() => {
      expect(screen.getByText("その商品は登録済みです")).toBeInTheDocument();
    });
    expect(screen.queryByText("保存できませんでした")).not.toBeInTheDocument();
  });

  it.each(failures)(
    "409 以外の失敗（%s）は「保存できませんでした」と表示し、閉じない",
    async (_label, reason, original) => {
      const user = userEvent.setup();
      const onClose = vi.fn();
      const onSave = vi.fn().mockRejectedValue(reason);
      render(
        <EditItemModal
          item={originalItem}
          isOpen={true}
          onClose={onClose}
          onSave={onSave}
        />,
      );
      await user.click(screen.getByRole("button", { name: "保存" }));

      expect(
        await screen.findByText("保存できませんでした"),
      ).toBeInTheDocument();
      if (original)
        expect(screen.queryByText(original)).not.toBeInTheDocument();
      expect(
        screen.queryByText("エラーが発生しました"),
      ).not.toBeInTheDocument();
      expect(onClose).not.toHaveBeenCalled();
      expect(screen.getByLabelText("名前")).toBeInTheDocument();
    },
  );

  it("キャンセルボタンを押すと onClose が呼ばれる", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const onSave = vi.fn();
    render(
      <EditItemModal
        item={originalItem}
        isOpen={true}
        onClose={onClose}
        onSave={onSave}
      />,
    );
    await user.click(screen.getByRole("button", { name: "キャンセル" }));
    expect(onClose).toHaveBeenCalled();
    expect(onSave).not.toHaveBeenCalled();
  });

  it("別商品に切り替えると入力中の値が破棄され新商品の値で初期化される", async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <EditItemModal
        item={originalItem}
        isOpen={true}
        onClose={vi.fn()}
        onSave={vi.fn()}
      />,
    );
    await user.clear(screen.getByLabelText("名前"));
    await user.type(screen.getByLabelText("名前"), "編集中");

    rerender(
      <EditItemModal
        item={secondItem}
        isOpen={true}
        onClose={vi.fn()}
        onSave={vi.fn()}
      />,
    );
    expect(screen.getByLabelText("名前")).toHaveValue("Second Item");
    expect(screen.getByLabelText("カテゴリ")).toHaveValue("その他");
  });
});
