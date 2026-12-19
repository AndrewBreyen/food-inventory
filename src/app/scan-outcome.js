// Turns one scan answer from the server into what the app must do next.
// Keep this pure so the message and dialog rules can be read in one place.
export function scanOutcome(result, { barcode, location, mode, askDetails = false }) {
  const prompt = result.expirationRequest || result.request || null;
  const outcome = { prompt, auditScan: result.auditScan || null, refresh: false, toast: null, dialog: null };

  if (result.status === 'expiration_requested') return outcome;
  if (result.status === 'waste_prompt') return { ...outcome, dialog: { type: 'waste', prompt: result } };
  if (result.status === 'not_in_inventory') return { ...outcome, toast: `Barcode ${barcode} is not in inventory` };
  if (result.status === 'test_scan') return { ...outcome, toast: result.message };
  if (result.status === 'audit_matched') return { ...outcome, toast: `${result.productName} found in inventory` };

  outcome.refresh = true;

  if (result.status === 'audit_unmatched') {
    outcome.toast = `${result.barcode} is missing from inventory`;
  } else if (result.status === 'needs_product') {
    const opensDialog = !prompt && askDetails;
    if (opensDialog) outcome.dialog = {
      type: 'product', barcode,
      pendingCount: result.pending.count, pendingDelta: result.pending.delta,
      pendingStock: result.pending.stockByLocation, details: result.pending.productDetails,
      lookUpOnOpen: !result.pending.productDetails && (!result.pending.lookupAfter || result.pending.lookupAfter <= Date.now()),
      ...(location && { initialLocation: location }),
    };
    outcome.toast = opensDialog || prompt
      ? `Barcode ${barcode} saved for product setup`
      : location ? `Barcode queued for ${location}` : 'Barcode queued for product setup';
  } else if (result.status === 'pending_removed') {
    outcome.toast = `Barcode ${barcode} removed from pending scans`;
  } else if (result.status === 'nothing_to_remove' || result.event?.delta === 0) {
    outcome.toast = `Nothing to remove for barcode ${barcode}`;
  } else {
    const storedIn = result.event?.location || location;
    const remaining = Number(result.product?.quantity);
    const quantityText = Number.isFinite(remaining) ? ` · ${remaining} in stock` : '';
    const wasted = Boolean(result.event?.wasteReason);
    const verb = wasted ? 'Wasted' : mode === 'remove' ? 'Removed' : 'Added';
    const place = wasted || mode === 'remove' ? 'from' : 'to';
    outcome.toast = storedIn
      ? `${verb} ${result.product.name} ${place} ${storedIn}${quantityText}`
      : `${verb} ${result.product.name}${quantityText}`;
  }

  return outcome;
}
