import { useEffect, useRef, useState } from 'react';
import { api } from '../../services/api.js';
import { categories, productLookupPath } from '../../app/constants.js';
import { scanLocation, scanLocations, totalStock, stockLocations } from '../../locations.js';
import { formatExpirationEntry, parseExpirationEntry } from '../../expiration.js';
import { stockSummary } from '../../app/formatters.js';
import { ExpirationDateField } from './ExpirationDateField.jsx';
import { isBackdropClick } from '../../app/dialog-click.js';

export function ProductDialog({ onClose, onSave, onSkipExpiration, existingProduct, initialBarcode = '', initialLocation = 'Pantry', initialCategory, pendingCount = 0, pendingDelta, pendingStock, initialDetails, lookUpOnOpen, expirationRequest }) {
  const dialog = useRef(null);
  const nameInput = useRef(null);
  const startingQuantity = pendingDelta === undefined ? Math.max(1, pendingCount) : Math.max(0, pendingDelta);
  const assigned = totalStock(pendingStock || {});
  const existingLocationQuantity = existingProduct
    ? Number(Object.entries(stockLocations(existingProduct)).find(([name]) => name === existingProduct.location || (scanLocation(name) && scanLocation(name) === scanLocation(existingProduct.location)))?.[1] ?? existingProduct.quantity ?? 0)
    : 0;
  const [form, setForm] = useState({
    barcode: existingProduct?.barcode || initialBarcode,
    name: existingProduct?.name || initialDetails?.name || '',
    brand: existingProduct?.brand || initialDetails?.brand || '',
    category: existingProduct?.category || initialCategory || initialDetails?.category || 'Pantry',
    location: expirationRequest ? (scanLocation(initialLocation) || 'Cabinets') : existingProduct?.location || initialLocation,
    quantity: existingProduct?.quantity ?? startingQuantity,
    unit: existingProduct?.unit || 'item',
  });
  const [source, setSource] = useState(initialDetails);
  const [lookup, setLookup] = useState('');
  const [date, setDate] = useState(() => formatExpirationEntry(expirationRequest?.expirationDate || existingProduct?.expirationDate));
  const [saveError, setSaveError] = useState('');
  const [saving, setSaving] = useState(false);
  const set = (key, value) => setForm(old => ({ ...old, [key]: value }));
  useEffect(() => {
    const element = dialog.current;
    element.showModal();
    return () => element.close();
  }, []);
  useEffect(() => {
    if (!expirationRequest) nameInput.current?.focus();
  }, [expirationRequest]);
  useEffect(() => {
    if (!lookUpOnOpen || !initialBarcode || initialDetails) return;
    const controller = new AbortController();
    api(productLookupPath(initialBarcode), { signal: controller.signal }).then(({ details }) => {
      if (!details || controller.signal.aborted) return;
      setForm(old => old.barcode === initialBarcode ? {
        ...old,
        name: old.name || details.name,
        brand: old.brand || details.brand,
        category: details.category || initialCategory || 'Other',
      } : old);
      setSource(details);
    }).catch(() => {});
    return () => controller.abort();
  }, [initialBarcode, initialCategory, initialDetails, lookUpOnOpen]);

  async function findProduct() {
    const barcode = form.barcode.trim();
    if (!barcode) return setLookup('Enter a barcode first.');
    setLookup('Looking up product…');
    try {
      const { details } = await api(productLookupPath(barcode));
      if (!details) return setLookup('No match found. Add the details manually.');
      setForm(old => old.barcode.trim() === barcode ? {
        ...old, name: details.name, brand: details.brand || old.brand, category: details.category || initialCategory || 'Other',
      } : old);
      setSource(details);
      setLookup('');
    } catch { setLookup('Lookup unavailable. You can still enter the details manually.'); }
  }
  async function submit(event) {
    event.preventDefault();
    if (saving) return;
    setSaveError('');
    const details = { ...form, ...(existingProduct && { productId: existingProduct.id }) };
    if (existingProduct) details.moveStockFrom = existingProduct.location;
    if (form.barcode === initialBarcode && pendingCount > 0) details.pendingDelta = pendingDelta ?? pendingCount;
    if (expirationRequest) {
      if (date.trim() || !expirationRequest.afterAdd) {
        details.expirationDate = parseExpirationEntry(date);
        if (!details.expirationDate) return setSaveError('Enter a valid expiration date in MM/DD/YY format.');
      }
      details.expirationRequestId = expirationRequest.id;
    }
    if (existingProduct && date.trim()) {
      details.expirationDate = parseExpirationEntry(date);
      if (!details.expirationDate) return setSaveError('Enter a valid expiration date in MM/DD/YY format.');
    }
    setSaving(true);
    try { await onSave(details); }
    catch (err) { setSaveError(err.message); }
    finally { setSaving(false); }
  }
  return <dialog ref={dialog} className="dialog product-dialog" aria-labelledby="product-heading" onCancel={event => {
    event.preventDefault();
    if (!saving) onClose();
  }} onClick={event => isBackdropClick(event) && !saving && onClose()}>
    <form onSubmit={submit}>
      <div className="dialog-top"><div><span className="eyebrow">YOUR INVENTORY</span><h2 id="product-heading">{existingProduct ? 'Edit food' : 'Add a food'}</h2></div><button type="button" className="close-btn" onClick={onClose} disabled={saving} aria-label="Close">×</button></div>
      <p className="muted">{expirationRequest ? existingProduct ? 'Update food details and its expiration date.' : 'Add the food and its expiration date.' : existingProduct ? 'Update the food details, location, or expiration date.' : 'Save it once, then every scan can update its quantity.'}</p>
      {!existingProduct && <label>Barcode <div className="lookup-row"><input value={form.barcode} readOnly={Boolean(expirationRequest)} onChange={e => set('barcode', e.target.value)} placeholder="Scan or enter a barcode" />{!expirationRequest && <button className="button button-light" type="button" onClick={findProduct}>Look up</button>}</div></label>}
      {lookup && <div className="lookup-note">{lookup}</div>}
      {source && source.code.replace(/^0+/, '') === form.barcode.trim().replace(/^0+/, '') &&
        <div className="lookup-note">Details from <a href={`https://world.openfoodfacts.org/product/${source.code}`} target="_blank" rel="noreferrer">Open Food Facts</a>. Review before saving.</div>}
      <label>Food name<input ref={nameInput} required value={form.name} onChange={e => set('name', e.target.value)} placeholder="e.g. Rolled oats" /></label>
      <div className="form-grid"><label>Brand<input value={form.brand} onChange={e => set('brand', e.target.value)} placeholder="Optional" /></label><label>Category<select value={form.category} onChange={e => set('category', e.target.value)}>{categories.map(c => <option key={c}>{c}</option>)}</select></label></div>
      {existingProduct && !expirationRequest && <><div className="form-grid"><label>Location<select value={form.location} onChange={e => set('location', e.target.value)}>{[...new Set([form.location, ...scanLocations])].map(location => <option key={location}>{location}</option>)}</select></label><label>Unit<input value={form.unit} onChange={e => set('unit', e.target.value)} placeholder="item, bag, jar…" /></label></div><p className="lookup-note">Changing location moves all {existingLocationQuantity} {existingProduct.unit || 'item'}{existingLocationQuantity === 1 ? '' : 's'} shown in this row.</p></>}
      {!existingProduct && <><div className="form-grid"><label>Starting amount<input type="number" min="0" step="1" value={form.quantity} readOnly={assigned > 0} onChange={e => set('quantity', e.target.value)} /></label><label>Unit<input value={form.unit} onChange={e => set('unit', e.target.value)} placeholder="item, bag, jar…" /></label></div>
        {assigned > 0 && <p className="lookup-note">Scanned to {stockSummary(pendingStock)}</p>}
        {(assigned === 0 || assigned < startingQuantity) && <label>{expirationRequest ? 'Add to' : assigned ? 'Store unassigned scans in' : 'Stored in'}
          {expirationRequest
            ? <select value={form.location} required onChange={e => set('location', e.target.value)}>{scanLocations.map(location => <option key={location}>{location}</option>)}</select>
            : <input value={form.location} onChange={e => set('location', e.target.value)} />}
        </label>}
      </>}
      {(expirationRequest || existingProduct) && <ExpirationDateField value={date} onChange={setDate} autoFocus={Boolean(expirationRequest)} required={Boolean(expirationRequest && !expirationRequest.afterAdd)} />}
      {saveError && <p className="error-banner" role="alert">{saveError}</p>}
      <div className="dialog-actions"><button type="button" className="button button-light" disabled={saving} onClick={onClose}>Cancel</button>{expirationRequest && <button type="button" className="button button-light" disabled={saving} onClick={() => onSkipExpiration?.(expirationRequest)}>Skip expiration</button>}<button className="button button-primary" type="submit" disabled={saving}>{saving ? 'Saving…' : existingProduct ? 'Save changes' : expirationRequest ? 'Save food and date' : 'Save food'}</button></div>
    </form>
  </dialog>;
}

