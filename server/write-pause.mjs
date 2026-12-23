export const WRITES_PAUSED_ERROR = 'Inventory changes are paused for maintenance. Try again shortly.';

export function inventoryWritesPaused(env = process.env) {
  return ['1', 'true'].includes(String(env.INVENTORY_WRITES_PAUSED ?? '').trim().toLowerCase());
}
