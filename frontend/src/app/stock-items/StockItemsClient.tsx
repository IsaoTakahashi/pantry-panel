"use client";

import { AnimatePresence, m } from "framer-motion";
import dynamic from "next/dynamic";
import { useMemo, useState } from "react";
import { MdClose, MdLink, MdLogout } from "react-icons/md";
import AuthGuard from "@/components/AuthGuard";
import FilterBar from "@/components/FilterBar";
import GroupSwitcher from "@/components/GroupSwitcher";
import ItemCard from "@/components/ItemCard";
import ItemCardSimple from "@/components/ItemCardSimple";
import { useAuth } from "@/contexts/AuthContext";
import { type FilterCondition, filterStockItems } from "@/lib/filterStockItems";
import type { StockItem } from "@/types/stockItem";
import StockItemsSkeleton from "./StockItemsSkeleton";
import { formatSnapshotAge } from "./snapshotAge";
import { useRenderTiming } from "./useRenderTiming";
import { useStockItems } from "./useStockItems";

const ConfirmDialog = dynamic(() => import("@/components/ConfirmDialog"), {
  ssr: false,
});
const CreateItemModal = dynamic(() => import("@/components/CreateItemModal"), {
  ssr: false,
});
const EditItemModal = dynamic(() => import("@/components/EditItemModal"), {
  ssr: false,
});
const ImageSelectionModal = dynamic(
  () => import("@/components/ImageSelectionModal"),
  { ssr: false },
);
const UrlRegistrationModal = dynamic(
  () => import("@/components/UrlRegistrationModal"),
  { ssr: false },
);

const INITIAL_FILTER: FilterCondition = {
  searchText: "",
  wantToBuyOnly: false,
  category: null,
};

export default function StockItemsClient({
  initialItems,
  renderedAt,
}: {
  initialItems: StockItem[] | null;
  // 一覧を取得して描画した時刻（epoch ms）。保存済み HTML から出たときの古さの
  // 判定と、Service Worker が保存してよい一覧の目印に使う。
  renderedAt: number;
}) {
  const {
    session,
    group,
    groups,
    switchGroup,
    signOut,
    loading: authLoading,
    refreshGroup,
    initialGroupId,
  } = useAuth();
  const accessToken = session?.access_token;
  useRenderTiming(accessToken);
  const activeGroupId = group?.groupId;
  const effectiveGroupId = group?.groupId ?? initialGroupId;
  const isGroupConfirmed = group != null;

  const {
    items,
    staleAgeMs,
    loading,
    error,
    mutationError,
    dismissMutationError,
    isModalOpen,
    urlModalOpen,
    prefill,
    editingItem,
    imageEditingItem,
    confirmDeleteItem,
    handleCreate,
    handleSave,
    pendingToggleIds,
    handleToggleWantToBuy,
    handleDelete,
    handleCancelDelete,
    handleConfirmDelete,
    handleOpenEdit,
    handleCloseEdit,
    handleOpenImageEdit,
    handleImageSelect,
    handleRenameGroup,
    handleCreateNewGroup,
    handleExtracted,
    handleCloseCreateModal,
    handleCloseImageEdit,
    setIsModalOpen,
    setUrlModalOpen,
  } = useStockItems(
    accessToken,
    effectiveGroupId,
    refreshGroup,
    isGroupConfirmed,
    initialItems,
    {
      renderedAt,
      onAccessDenied: (status) => {
        // 403 は所属を取り直す合図。所属なしなら AuthGuard が /no-group へ移す。
        if (status === 401) void signOut();
        else void refreshGroup();
      },
    },
  );
  const isStale = staleAgeMs !== null;

  const [filter, setFilter] = useState<FilterCondition>(INITIAL_FILTER);
  const [viewMode, setViewMode] = useState<"normal" | "simple">("normal");

  const filteredItems = useMemo(
    () => filterStockItems(items, filter),
    [items, filter],
  );

  const Card = viewMode === "simple" ? ItemCardSimple : ItemCard;

  const handleCreateAndResetFilter = async (
    name: string,
    category: string,
    wantToBuy: boolean,
    imageUrl: string | null,
    sourceUrl: string | null,
  ) => {
    await handleCreate(name, category, wantToBuy, imageUrl, sourceUrl);
    setFilter(INITIAL_FILTER);
  };

  if (authLoading && initialItems === null) return <StockItemsSkeleton />;

  return (
    <AuthGuard>
      <div
        className="min-h-screen bg-slate-50"
        data-stock-snapshot-at={initialItems !== null ? renderedAt : undefined}
      >
        <header className="bg-white border-b border-slate-100 py-2 px-4">
          <div className="max-w-6xl mx-auto flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-[#00d1b2] to-[#0d9488] flex items-center justify-center shrink-0">
                <span className="text-white text-sm font-bold select-none">
                  P
                </span>
              </div>
              <h1 className="text-xl font-extrabold text-slate-900 tracking-tight">
                Pantry Panel
              </h1>
            </div>
            <div className="flex items-center gap-3 text-sm">
              {isStale && (
                <span
                  role="status"
                  className="flex items-center gap-1.5 rounded-full bg-teal-50 px-2.5 py-1 text-xs text-teal-700"
                >
                  <span
                    aria-hidden
                    className="size-3 rounded-full border-2 border-teal-600 border-t-transparent motion-safe:animate-spin"
                  />
                  {formatSnapshotAge(staleAgeMs)}の在庫・更新中
                </span>
              )}
              <GroupSwitcher
                groups={groups}
                activeGroup={group}
                onSwitch={switchGroup}
                onCreateGroup={handleCreateNewGroup}
                onRenameGroup={handleRenameGroup}
              />
              {group?.role === "owner" && (
                <a
                  href="/invite"
                  className="flex items-center gap-1.5 h-8 px-2.5 rounded-lg bg-slate-100 hover:bg-slate-200 transition-colors text-sm text-slate-500 no-underline"
                >
                  <MdLink aria-hidden size={16} />
                </a>
              )}
              <button
                type="button"
                onClick={() => signOut()}
                title="サインアウト"
                aria-label="サインアウト"
                className="flex items-center justify-center w-8 h-8 rounded-lg bg-slate-100 hover:bg-slate-200 transition-colors text-slate-500 border-0 cursor-pointer"
              >
                <MdLogout aria-hidden size={18} />
              </button>
            </div>
          </div>
        </header>
        {isStale && (
          <div
            role="progressbar"
            aria-label="最新の在庫を取得中"
            className="h-0.5 bg-[#00d1b2] motion-safe:animate-pulse"
          />
        )}
        <main className="max-w-6xl mx-auto px-4 py-4">
          {loading ? (
            <p className="text-center py-12 text-gray-600">Loading...</p>
          ) : error ? (
            <p className="text-center py-12 text-red-600">
              商品を取得できませんでした
            </p>
          ) : (
            <>
              {mutationError && (
                <div
                  role="alert"
                  className="mb-4 flex items-center justify-between gap-2 rounded-xl bg-red-50 px-4 py-2 text-red-700"
                >
                  <span>{mutationError}</span>
                  <button
                    type="button"
                    onClick={dismissMutationError}
                    aria-label="エラーを閉じる"
                    className="shrink-0 rounded-full p-2 hover:bg-red-100"
                  >
                    <MdClose aria-hidden size={20} />
                  </button>
                </div>
              )}
              <div className="mb-4 flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
                <FilterBar
                  value={filter}
                  onChange={setFilter}
                  viewMode={viewMode}
                  onViewModeChange={setViewMode}
                />
                <div className="flex w-full items-center gap-2 md:w-auto md:self-start">
                  <button
                    type="button"
                    onClick={() => setIsModalOpen(true)}
                    className="flex-1 bg-[#00d1b2] hover:bg-[#00c4a7] text-white px-4 py-2 rounded-xl font-bold md:flex-none"
                  >
                    商品を追加
                  </button>
                  <button
                    type="button"
                    onClick={() => setUrlModalOpen(true)}
                    aria-label="URLから追加"
                    className="shrink-0 bg-[#00d1b2] hover:bg-[#00c4a7] text-white px-3 py-2.5 rounded-xl font-bold"
                  >
                    <MdLink aria-hidden size={20} />
                  </button>
                </div>
              </div>
              <ConfirmDialog
                isOpen={!!confirmDeleteItem}
                message={`「${confirmDeleteItem?.name}」を削除しますか？`}
                onConfirm={handleConfirmDelete}
                onCancel={handleCancelDelete}
              />
              <CreateItemModal
                isOpen={isModalOpen}
                initialName={prefill.name || filter.searchText}
                initialCategory={filter.category ?? "★"}
                initialWantToBuy={filter.wantToBuyOnly}
                initialImageUrl={prefill.imageUrl}
                initialSourceUrl={prefill.sourceUrl}
                onClose={handleCloseCreateModal}
                onCreate={handleCreateAndResetFilter}
              />
              <UrlRegistrationModal
                isOpen={urlModalOpen}
                onClose={() => setUrlModalOpen(false)}
                onExtracted={handleExtracted}
                accessToken={accessToken}
                activeGroupId={activeGroupId}
              />
              <EditItemModal
                item={editingItem}
                isOpen={!!editingItem}
                onClose={handleCloseEdit}
                onSave={handleSave}
              />
              <ImageSelectionModal
                item={
                  imageEditingItem ?? {
                    id: "",
                    name: "",
                    category: "",
                    imageUrl: null,
                    sourceUrl: null,
                    wantToBuy: false,
                    createdAt: "",
                    updatedAt: "",
                    sortedAt: "",
                  }
                }
                isOpen={!!imageEditingItem}
                onClose={handleCloseImageEdit}
                onSelect={handleImageSelect}
                accessToken={accessToken}
                activeGroupId={activeGroupId}
              />
              {items.length === 0 ? (
                <p className="text-center py-12 text-gray-600">
                  商品がありません
                </p>
              ) : filteredItems.length === 0 ? (
                <p className="text-center py-12 text-gray-600">
                  該当する商品がありません
                </p>
              ) : (
                <m.div
                  layout
                  aria-busy={isStale}
                  className={`grid grid-cols-1 sm:grid-cols-2 md:grid-cols-2 lg:grid-cols-3 ${viewMode === "simple" ? "gap-1.5" : "gap-3"} ${isStale ? "opacity-[.55]" : ""}`}
                >
                  <AnimatePresence mode="popLayout">
                    {filteredItems.map((item) => (
                      <m.div
                        key={item.id}
                        layout
                        initial={{ opacity: 0, y: -12 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, y: -12 }}
                        transition={{ duration: 0.5 }}
                      >
                        <Card
                          item={item}
                          onDelete={handleDelete}
                          onEdit={handleOpenEdit}
                          onToggleWantToBuy={handleToggleWantToBuy}
                          onImageEdit={handleOpenImageEdit}
                          isTogglingWantToBuy={pendingToggleIds.has(item.id)}
                        />
                      </m.div>
                    ))}
                  </AnimatePresence>
                </m.div>
              )}
            </>
          )}
        </main>
      </div>
    </AuthGuard>
  );
}
