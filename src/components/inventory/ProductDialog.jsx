import { useEffect, useRef, useState } from 'react';
import { api } from '../../services/api.js';
import { expirationDateFormat, productLookupPath } from '../../app/constants.js';
import { scanLocation, totalStock, stockLocations } from '../../locations.js';
import { spaces } from '../../spaces.js';
import { expirationDates, formatExpirationEntry, parseExpirationEntry, productLots } from '../../expiration.js';
import { stockSummary } from '../../app/formatters.js';
import { ExpirationDateField } from './ExpirationDateField.jsx';
import { isBackdropClick } from '../../app/dialog-click.js';

export function ProductDialog({ space = spaces.food, onClose, onSave, onSkipExpiration, existingProduct, initialBarcode = '', initialLocation = space.defaultLocation, initialCategory, pendingCount = 0, pendingDelta, pendingStock, initialDetails, lookUpOnOpen, expirationRequest }) {
  const dialog = useRef(null);
  const nameInput = useRef(null);
  const addingExpiration = Boolean(space.features.expiration && existingProduct && expirationRequest);
  const startingQuantity = pendingDelta === undefined ? Math.max(1, pendingCount) : Math.max(0, pendingDelta);
  const assigned = totalStock(pendingStock || {});
  const existingLocationQuantity = existingProduct
    ? Number(Object.entries(stockLocations(existingProduct, space)).find(([name]) => name === existingProduct.location || (scanLocation(name, space) && scanLocation(name, space) === scanLocation(existingProduct.location, space)))?.[1] ?? existingProduct.quantity ?? 0)
    : 0;
  const [form, setForm] = useState({
    barcode: existingProduct?.barcode || initialBarcode,
    name: existingProduct?.name || initialDetails?.name || '',
    brand: existingProduct?.brand || initialDetails?.brand || '',
    category: existingProduct?.category || initialCategory || initialDetails?.category || space.categories[0],
    location: expirationRequest ? (scanLocation(initialLocation, space) || space.defaultLocation) : existingProduct?.location || initialLocation,
    quantity: existingProduct?.quantity ?? startingQuantity,
    unit: existingProduct?.unit || 'item',
  });
  const [source, setSource] = useState(initialDetails);
  const [lookup, setLookup] = useState('');
  const initialLots = space.features.expiration && existingProduct ? productLots(existingProduct) : [];
  const [lots, setLots] = useState(() => initialLots.map(lot => ({ ...lot, date: formatExpirationEntry(lot.expirationDate) })));
  const [date, setDate] = useState(() => formatExpirationEntry(addingExpiration ? '' : (expirationRequest?.expirationDate || (initialLots.length ? '' : existingProduct?.expirationDate))));
  const [saveError, setSaveError] = useState('');
  const [saving, setSaving] = useState(false);
  const [skipping, setSkipping] = useState(false);
  const skipInFlight = useRef(false);
  const currentDates = space.features.expiration && existingProduct ? expirationDates(existingProduct) : [];
  const addedQuantity = expirationRequest?.quantity ?? 1;
  const addedLocation = expirationRequest?.location || existingProduct?.location || form.location;
  const set = (key, value) => setForm(old => ({ ...old, [key]: value }));
  const setLotDate = (index, value) => setLots(old => old.map((lot, lotIndex) => lotIndex === index ? { ...lot, date: value } : lot));
  const removeLot = index => setLots(old => old.filter((_, lotIndex) => lotIndex !== index));
  useEffect(() => {
    const element = dialog.current;
    element.showModal();
    return () => element.close();
  }, []);
  useEffect(() => {
    if (!expirationRequest) nameInput.current?.focus();
  }, [expirationRequest]);
  useEffect(() => {
    if (!space.features.lookup || !lookUpOnOpen || !initialBarcode || initialDetails) return;
    const controller = new AbortController();
    api(productLookupPath(initialBarcode, space.id), { signal: controller.signal }).then(({ details }) => {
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
  }, [initialBarcode, initialCategory, initialDetails, lookUpOnOpen, space]);

  async function findProduct() {
    if (!space.features.lookup) return;
    const barcode = form.barcode.trim();
    if (!barcode) return setLookup('Enter a barcode first.');
    setLookup('Looking up product…');
    try {
      const { details } = await api(productLookupPath(barcode, space.id));
      if (!details) return setLookup('No match found. Add the details manually.');
      setForm(old => old.barcode.trim() === barcode ? {
        ...old, name: details.name, brand: details.brand || old.brand, category: details.category || initialCategory || 'Other',
      } : old);
      setSource(details);
      setLookup('');
    } catch { setLookup('Lookup unavailable. You can still enter the details manually.'); }
  }
  async function skip() {
    if (skipInFlight.current || saving || !expirationRequest) return;
    skipInFlight.current = true;
    setSkipping(true);
    setSaveError('');
    try { await onSkipExpiration?.(expirationRequest); }
    catch (err) { setSaveError(err.message || 'Could not skip expiration. Try again.'); }
    finally { skipInFlight.current = false; setSkipping(false); }
  }
  async function submit(event) {
    event.preventDefault();
    if (saving || skipping) return;
    setSaveError('');
    const details = { ...form, ...(existingProduct && { productId: existingProduct.id }) };
    if (existingProduct) details.moveStockFrom = existingProduct.location;
    if (form.barcode === initialBarcode && pendingCount > 0) details.pendingDelta = pendingDelta ?? pendingCount;
    if (expirationRequest && space.features.expiration) {
      details.expirationDate = parseExpirationEntry(date);
      if (!details.expirationDate) return setSaveError('Enter a valid expiration date in MM/DD/YY format.');
      details.expirationRequestId = expirationRequest.id;
    }
    if (space.features.expiration && existingProduct && !expirationRequest && initialLots.length > 0) {
      const editedLots = [];
      for (const lot of lots) {
        const expirationDate = parseExpirationEntry(lot.date);
        if (!expirationDate) return setSaveError('Enter a valid expiration date in MM/DD/YY format.');
        editedLots.push({ expirationDate, quantity: lot.quantity, location: lot.location });
      }
      details.lots = editedLots;
    } else if (space.features.expiration && existingProduct && !expirationRequest && date.trim()) {
      details.expirationDate = parseExpirationEntry(date);
      if (!details.expirationDate) return setSaveError('Enter a valid expiration date in MM/DD/YY format.');
    }
    setSaving(true);
    try { await onSave(details); }
    catch (err) { setSaveError(err.message); }
    finally { setSaving(false); }
  }
  const heading = addingExpiration
    ? expirationRequest.afterAdd ? 'Add expiration date' : 'Set expiration date'
    : existingProduct ? `Edit ${space.item}` : `Add ${/^[aeiou]/i.test(space.item) ? 'an' : 'a'} ${space.item}`;
  const description = addingExpiration
    ? expirationRequest.afterAdd
      ? `Add a date for ${addedQuantity} new ${existingProduct.unit || 'item'}${addedQuantity === 1 ? '' : 's'} in ${addedLocation}.`
      : 'Add an expiration date for this food.'
    : expirationRequest ? 'Add the food and its expiration date.'
      : existingProduct
        ? (space.features.expiration ? `Update the ${space.item} details, location, or expiration dates.` : `Update the ${space.item} details or location.`)
        : 'Save it once, then every scan can update its quantity.';
  return <dialog ref={dialog} className="dialog product-dialog" aria-labelledby="product-heading" onCancel={event => {
    event.preventDefault();
    if (!saving) onClose();
  }} onClick={event => isBackdropClick(event) && !saving && onClose()}>
    <form onSubmit={submit}>
      <div className="dialog-top"><div><span className="eyebrow">YOUR INVENTORY</span><h2 id="product-heading">{heading}</h2></div><button type="button" className="close-btn" onClick={onClose} disabled={saving} aria-label="Close">×</button></div>
      <p className="muted">{description}</p>
      {addingExpiration ? <>
        <div className="expiration-product"><strong>{existingProduct.name}</strong><code>{existingProduct.barcode}</code></div>
        <p className="lookup-note">{currentDates.length
          ? `Current dates: ${currentDates.map(value => expirationDateFormat.format(new Date(`${value}T00:00:00Z`))).join(' · ')}`
          : 'No expiration date is set yet.'}</p>
      </> : <>
        {!existingProduct && <label>Barcode <div className="lookup-row"><input value={form.barcode} readOnly={Boolean(expirationRequest)} onChange={e => set('barcode', e.target.value)} placeholder="Scan or enter a barcode" />{space.features.lookup && !expirationRequest && <button className="button button-light" type="button" onClick={findProduct}>Look up</button>}</div></label>}
        {lookup && <div className="lookup-note">{lookup}</div>}
        {space.features.lookup && source && source.code.replace(/^0+/, '') === form.barcode.trim().replace(/^0+/, '') &&
          <div className="lookup-note">Details from <a href={`${space.lookupSite.productBase}${source.code}`} target="_blank" rel="noreferrer">{space.lookupSite.name}</a>. Review before saving.</div>}
        <label>{space.itemTitle} name<input ref={nameInput} required value={form.name} onChange={e => set('name', e.target.value)} placeholder={space.id === 'food' ? 'e.g. Rolled oats' : 'e.g. AA batteries'} /></label>
        <div className="form-grid"><label>Brand<input value={form.brand} onChange={e => set('brand', e.target.value)} placeholder="Optional" /></label><label>Category<select value={form.category} onChange={e => set('category', e.target.value)}>{space.categories.map(c => <option key={c}>{c}</option>)}</select></label></div>
        {existingProduct && !expirationRequest && <><div className="form-grid"><label>Location<select value={form.location} onChange={e => set('location', e.target.value)}>{[...new Set([form.location, ...space.locations])].map(location => <option key={location}>{location}</option>)}</select></label><label>Unit<input value={form.unit} onChange={e => set('unit', e.target.value)} placeholder="item, bag, jar…" /></label></div><p className="lookup-note">Changing location moves all {existingLocationQuantity} {existingProduct.unit || 'item'}{existingLocationQuantity === 1 ? '' : 's'} shown in this row.</p></>}
        {!existingProduct && <><div className="form-grid"><label>Starting amount<input type="number" min="0" step="1" value={form.quantity} readOnly={assigned > 0} onChange={e => set('quantity', e.target.value)} /></label><label>Unit<input value={form.unit} onChange={e => set('unit', e.target.value)} placeholder={space.id === 'food' ? 'item, bag, jar…' : 'item, pack, box…'} /></label></div>
          {assigned > 0 && <p className="lookup-note">Scanned to {stockSummary(pendingStock)}</p>}
          {(assigned === 0 || assigned < startingQuantity) && <label>{expirationRequest ? 'Add to' : assigned ? 'Store unassigned scans in' : 'Stored in'}
            {expirationRequest
              ? <select value={form.location} required onChange={e => set('location', e.target.value)}>{space.locations.map(location => <option key={location}>{location}</option>)}</select>
              : space.id === 'food'
                ? <input value={form.location} onChange={e => set('location', e.target.value)} />
                : <select value={form.location} required onChange={e => set('location', e.target.value)}>{space.locations.map(location => <option key={location}>{location}</option>)}</select>}
          </label>}
        </>}
      </>}
      {space.features.expiration && (expirationRequest ? <ExpirationDateField value={date} onChange={setDate} autoFocus required />
        : existingProduct && initialLots.length > 0 ? <div className="lot-editor">
          <span className="lookup-note">Expiration dates</span>
          {lots.map((lot, index) => <div className="lot-edit-row" key={`${index}-${lot.expirationDate}-${lot.location}`}>
            <ExpirationDateField label={`${lot.quantity} ${existingProduct.unit || 'item'}${lot.quantity === 1 ? '' : 's'} · ${lot.location || space.defaultLocation}`} hint={false} required value={lot.date} onChange={value => setLotDate(index, value)}
              action={<button type="button" className="button button-light" onClick={() => removeLot(index)}>Remove</button>} />
          </div>)}
          {!lots.length && <p className="lookup-note">No expiration dates. Save changes to clear the dates.</p>}
        </div>
        : existingProduct ? <ExpirationDateField value={date} onChange={setDate} required={false} /> : null)}
      {saveError && <p className="error-banner" role="alert">{saveError}</p>}
      <div className="dialog-actions"><button type="button" className="button button-light" disabled={saving} onClick={onClose}>Cancel</button>{expirationRequest && space.features.expiration && <button type="button" className="button button-light" disabled={saving || skipping} onClick={skip}>{skipping ? 'Skipping…' : 'Skip expiration'}</button>}<button className="button button-primary" type="submit" disabled={saving || skipping}>{saving ? 'Saving…' : addingExpiration ? 'Save date' : existingProduct ? 'Save changes' : expirationRequest ? 'Save food and date' : `Save ${space.item}`}</button></div>
    </form>
  </dialog>;
}
