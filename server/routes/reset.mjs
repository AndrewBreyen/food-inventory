import { isInventoryAdmin } from '../inventory-reset.mjs';
import { json, reset } from './shared.mjs';

// POST /api/scans with action delete_all_inventory: run one batch of the reset.
export async function inventoryResetRoute(event, input) {
  if (!isInventoryAdmin(event)) return json(403, { error: 'An inventory admin must confirm this action.' });
  try {
    return await reset.advance(input, json);
  } catch (error) {
    console.error('Inventory reset failed', { name: error.name, message: error.message });
    return json(503, { error: 'Inventory clearing could not continue. Try again or reopen Admin.' });
  }
}
