import { useEffect, useRef, useState } from 'react';
import { MoveDialog } from '../components/inventory/MoveDialog.jsx';
import { expirationDates } from '../expiration.js';
import { pluralUnit } from '../app/formatters.js';
import { spaces } from '../spaces.js';

// A whole-number field, so a large change takes one edit instead of many taps.
export function QuantityField({ value, unit, name, onCommit }) {
  const [draft, setDraft] = useState(String(value));
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const latestValue = useRef(value);
  useEffect(() => {
    latestValue.current = value;
    setDraft(String(value));
  }, [value]);
  async function commit() {
    if (savingRef.current) return;
    const typed = draft.trim();
    const parsed = Number(typed);
    const current = Number(latestValue.current);
    if (typed === '' || !Number.isFinite(parsed) || parsed < 0) {
      setDraft(String(latestValue.current));
      return;
    }
    const next = Math.floor(parsed);
    if (next === current) {
      setDraft(String(latestValue.current));
      return;
    }
    savingRef.current = true;
    setSaving(true);
    let saved;
    try { saved = await onCommit(next); }
    catch { saved = false; }
    finally { savingRef.current = false; setSaving(false); }
    if (!saved) setDraft(String(latestValue.current));
  }
  return <input
    className="quantity-input" type="number" min="0" max="9999" inputMode="numeric"
    value={draft} aria-label={`Quantity of ${name} in ${pluralUnit(unit || 'items', value)}`}
    readOnly={saving}
    onChange={event => setDraft(event.target.value)}
    onBlur={commit}
    onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur(); } }}
  />;
}

export function ItemListPage({ data, list, filters, actions, format, space = spaces.food }) {
  const { rows: filtered, hasFilters } = list;
  const { query, setQuery, category, setCategory, categories, locationFilter, setLocationFilter, locationOptions, sortOrder, setSortOrder, clear } = filters;
  const { clearingPendingScans, clearPendingScans, openDialog, changeStock, setStock, moveProduct } = actions;
  const { stockSummary, foodEmoji, daysUntilExpiration, expirationDateFormat } = format;
  const emojiFor = format.itemEmoji || foodEmoji;
  const searchInput = useRef(null);
  const [moving, setMoving] = useState(null);
  const foodCount = new Set(filtered.map(product => product.id)).size;
  const allCategory = `All ${space.items}`;
  const countLabel = count => `${count} ${count === 1 ? space.item : space.items}`;

  // "/" jumps to the search field, like a browser find box.
  useEffect(() => {
    function focusSearch(event) {
      if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey) return;
      const tag = event.target?.tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || event.target?.isContentEditable) return;
      event.preventDefault();
      searchInput.current?.focus();
    }
    window.addEventListener('keydown', focusSearch);
    return () => window.removeEventListener('keydown', focusSearch);
  }, []);

  async function move(product, location) {
    await moveProduct(product, location);
    setMoving(null);
  }

  return <>
<section className="inventory-section">
          <div className="section-head"><div><div className="eyebrow">THE SHELVES</div><h2>Your {space.items} <span className="count-pill">{foodCount}</span></h2></div><button className="button button-primary" onClick={() => openDialog({ type: 'product', barcode: '' })}><span>＋</span> Add {space.item}</button></div>
          <div className="toolbar">
            <div className="search-wrap"><span aria-hidden="true">⌕</span><input ref={searchInput} value={query} aria-label="Search your inventory" onChange={e => setQuery(e.target.value)} placeholder="Search your inventory" /></div>
            <label className="filter-wrap"><span>Category</span><select aria-label="Filter by category" value={category} onChange={e => setCategory(e.target.value)}><option>{allCategory}</option>{categories.map(c => <option key={c}>{c}</option>)}</select></label>
            <label className="filter-wrap"><span>Location</span><select aria-label="Filter by location" value={locationFilter} onChange={e => setLocationFilter(e.target.value)}><option value="">All locations</option>{locationOptions.map(location => <option key={location}>{location}</option>)}</select></label>
            <label className="filter-wrap"><span>Sort</span><select aria-label={`Sort ${space.items}`} value={sortOrder} onChange={e => setSortOrder(e.target.value)}><option value="name">Name A–Z</option><option value="updated">Recently updated</option>{space.features.expiration && <option value="expiration">Expiration date</option>}<option value="quantity">Quantity</option></select></label>
          </div>
          {hasFilters && <div className="filter-chips"><span>{countLabel(foodCount)} match</span>{query && <span className="filter-chip">“{query}”</span>}{category !== allCategory && <span className="filter-chip">{category}</span>}{locationFilter && <span className="filter-chip">{locationFilter}</span>}<button type="button" className="link-button" onClick={clear}>Clear filters</button></div>}
          {data.pendingScans.length > 0 && <div className="pending-box">
            <div className="pending-box-heading"><div><strong>{data.pendingScans.length} pending scan{data.pendingScans.length > 1 ? 's' : ''}</strong><p>Add details for barcodes that haven’t been matched automatically.</p></div><button type="button" className="button button-light" disabled={clearingPendingScans} onClick={clearPendingScans}>{clearingPendingScans ? 'Clearing…' : 'Clear pending scans'}</button></div>
            <div className="pending-list">{data.pendingScans.map(item => <button key={item.id} onClick={() => openDialog({
              type: 'product', barcode: item.barcode, pendingCount: item.count, pendingDelta: item.delta,
              pendingStock: item.stockByLocation, details: item.productDetails, lookUpOnOpen: !item.lookupAfter || item.lookupAfter <= Date.now(),
            })}>
              {item.productDetails ? <strong>{item.productDetails.name}</strong> : <code>{item.barcode}</code>}
              <span>{item.count} scan{item.count === 1 ? '' : 's'}{Object.keys(item.stockByLocation || {}).length > 0 && ` · ${stockSummary(item.stockByLocation)}`} · {item.productDetails ? 'Review match' : 'Add details'} →</span>
            </button>)}</div>
          </div>}
          {filtered.length === 0 ? <div className="empty-state"><div className="empty-illustration">{space.id === 'food' ? '🥣' : '📦'}</div><h3>{hasFilters ? `No ${space.items} found` : 'Your inventory is ready'}</h3><p>{hasFilters ? 'Try another search or change the filters.' : `Add your first ${space.item}, or scan a barcode to get started.`}</p>{hasFilters ? <button className="button button-light" onClick={clear}>Clear filters</button> : !data.products.length && <button className="button button-primary" onClick={() => openDialog({ type: 'product', barcode: '' })}>＋ Add your first {space.item}</button>}</div>
            : <div className="product-list">
              {filtered.map((product, i) => <article className="product-row" key={JSON.stringify([product.id, product.location])}>
                <div className="food-cell">
                  <div className={`food-emoji tone-${i % 5}`}>{emojiFor(product.category)}</div>
                  <div className="food-content">
                    <div className="food-heading">
                      <button type="button" className="food-edit-button" aria-label={`Edit ${product.name}`} onClick={() => openDialog({ type: 'product', product })}>
                        <strong>{product.name}</strong><span aria-hidden="true">✎</span>
                      </button>
                      {product.quantity > 0 && product.quantity <= 2 && <span className="low-badge">LOW HERE</span>}
                      <button type="button" className="info-button" aria-label={`More information about ${product.name}`} title="More product information" onClick={() => openDialog({ type: 'info', product })}>
                        <svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.2"/><path d="M8 7v4M8 4.7h.01"/></svg>
                      </button>
                    </div>
                    <div className="food-meta"><small>{[product.brand, product.category].filter(Boolean).join(' · ')}</small></div>
                    {space.features.expiration && (expirationDates(product).length
                      ? <small className={daysUntilExpiration(expirationDates(product)[0]) < 0 ? 'expiration-date expired' : 'expiration-date'}>Expires {expirationDates(product).map((date, index) => <span key={date}>{index > 0 && ' · '}<time dateTime={date}>{expirationDateFormat.format(new Date(`${date}T00:00:00Z`))}</time></span>)}</small>
                      : filtered.findIndex(item => item.id === product.id) === i && <button type="button" className="expiration-add" aria-label={`Add expiration date for ${product.name}`} onClick={() => openDialog({ type: 'product', product })}>Add expiration date</button>)}
                  </div>
                </div>
                <div className="product-row-details">
                  <div className="location-cell"><span className="pin" aria-hidden="true">⌖</span>{product.location}<button type="button" className="link-button" aria-label={`Move ${product.name} to another location`} onClick={() => setMoving(product)}>Move</button></div>
                  <div className="quantity-cell">
                    <div className="stock-controls">
                      <button aria-label={`Remove one ${product.name} from ${product.location}`} onClick={() => changeStock(product, -1)}>−</button>
                      <div className="quantity-value"><QuantityField value={product.quantity} unit={product.unit} name={product.name} onCommit={value => setStock(product, value)} /><small>{pluralUnit(product.unit, product.quantity)}</small></div>
                      <button aria-label={`Add one ${product.name} to ${product.location}`} onClick={() => changeStock(product, 1)}>＋</button>
                    </div>
                  </div>
                </div>
              </article>)}
            </div>}
        </section>
        {data.inventoryReset && <section className="inventory-admin" aria-labelledby="inventory-admin-heading">
          <h2 id="inventory-admin-heading">Admin</h2>
          <button type="button" className="button button-light" onClick={() => {
            openDialog({ type: 'delete-inventory', reset: data.inventoryReset });
          }}>{data.inventoryReset.active ? 'Finish clearing inventory' : 'Delete all inventory'}</button>
        </section>}
        {moving && <MoveDialog product={moving} locations={locationOptions} onClose={() => setMoving(null)} onMove={move} />}
  </>;
}
