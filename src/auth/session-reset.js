import { clearCachedInventory, resetInventoryPrefetch } from '../hooks/useInventory.js';

export const EXPIRED_SIGN_IN_MESSAGE = 'Your sign-in expired. Sign in again.';

export function clearSessionCache() {
  clearCachedInventory();
  resetInventoryPrefetch();
}
