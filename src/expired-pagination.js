export const expiredItemsPageSize = 15;

export function paginateExpiredItems(items, pageIndex, pageSize = expiredItemsPageSize) {
  const pageCount = Math.ceil(items.length / pageSize);
  const page = Math.max(0, Math.min(pageIndex, pageCount - 1));
  return {
    items: items.slice(page * pageSize, (page + 1) * pageSize),
    page,
    pageCount,
  };
}
