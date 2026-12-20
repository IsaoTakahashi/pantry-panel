import type { StockItem } from "@/types/stockItem";

// 一覧はサーバーと同じ sortedAt の降順。Go の時刻は小数点以下の桁数が揃わず
// 文字列比較では順序がずれるので、時刻として比べる。
function time(item: StockItem): number {
  return Date.parse(item.sortedAt);
}

// 同じ時刻の商品の後ろ（降順で最初に古くなる位置）に入れる。
function insertSorted(items: StockItem[], item: StockItem): StockItem[] {
  const t = time(item);
  const index = items.findIndex((i) => time(i) < t);
  const at = index === -1 ? items.length : index;
  return [...items.slice(0, at), item, ...items.slice(at)];
}

export function removeStockItem(items: StockItem[], id: string): StockItem[] {
  return items.filter((i) => i.id !== id);
}

export function addStockItem(items: StockItem[], item: StockItem): StockItem[] {
  return insertSorted(removeStockItem(items, item.id), item);
}

export function replaceStockItem(
  items: StockItem[],
  item: StockItem,
): StockItem[] {
  const index = items.findIndex((i) => i.id === item.id);
  if (index === -1) return items;
  if (time(items[index]) === time(item)) {
    return items.map((i, n) => (n === index ? item : i));
  }
  return addStockItem(items, item);
}
