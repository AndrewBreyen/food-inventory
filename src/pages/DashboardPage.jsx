import { ExpirationSummary } from '../components/inventory/ExpirationSummary.jsx';
import { spaces } from '../spaces.js';
import { wasteReasonLabel } from '../waste.js';

// Drawn instead of text symbols, so each card shows the same picture on every device.
const statIcons = {
  items: <><rect x="3.2" y="8.6" width="9.6" height="4.4" rx="1.2"/><rect x="4.8" y="5.4" width="6.4" height="3.2" rx="1.1"/><path d="M6.4 3h3.2"/></>,
  foods: <><path d="M7.9 2.8H13v5.1l-5.1 5.1a1.2 1.2 0 0 1-1.7 0L3 9.8a1.2 1.2 0 0 1 0-1.7Z"/><circle cx="10.6" cy="5.4" r=".9"/></>,
  low: <><path d="M8 2.8v6.4"/><path d="M5.3 6.6 8 9.3l2.7-2.7"/><path d="M3.2 12.4h9.6"/></>,
  expiring: <><circle cx="8" cy="8.2" r="5"/><path d="M8 5.6v2.8l1.9 1.2"/></>,
};

function StatIcon({ name, tone }) {
  return <span className={`stat-icon ${tone}`} aria-hidden="true">
    <svg viewBox="0 0 16 16">{statIcons[name]}</svg>
  </span>;
}

export function DashboardPage({ data, stats, view, space = spaces.food }) {
  const {
    total, low, pendingScanTotal, locationTotals, activeCategoryTotals,
    activeLocationCount, datedFoods, expirationStats,
  } = stats;
  const { scanLocations, categories, latest, shortDate, onEditFood } = view;

  return <>

        <div className="stats-grid">
          <div className="stat-card"><div className="stat-top"><span>ITEMS IN STOCK</span><StatIcon name="items" tone="green"/></div><strong>{total}</strong><small>across {data.products.length} different {space.items}</small></div>
          <div className="stat-card"><div className="stat-top"><span>{space.items.toUpperCase()} TRACKED</span><StatIcon name="foods" tone="yellow"/></div><strong>{data.products.length}</strong><small>in {activeCategoryTotals.length} of {categories.length} categories</small></div>
          <div className="stat-card"><div className="stat-top"><span>RUNNING LOW</span><StatIcon name="low" tone="peach"/></div><strong>{low}</strong><small>{low ? '2 or fewer items in stock' : `all ${space.items} have more than 2`}</small></div>
          {space.features.expiration && <div className="stat-card"><div className="stat-top"><span>EXPIRING SOON</span><StatIcon name="expiring" tone="yellow"/></div><strong>{expirationStats.expiring}</strong><small>{expirationStats.expired} already expired</small></div>}
        </div>
        {space.features.expiration && <ExpirationSummary
          products={data.products}
          onEdit={onEditFood}
          coverage={data.products.length ? `${datedFoods} of ${data.products.length} foods have a date` : ''}
        />}
        <section className="location-summary" aria-labelledby="location-summary-heading">
          <div className="section-head"><div><div className="eyebrow">WHERE IT’S STORED</div><h2 id="location-summary-heading">Stock by location</h2></div><span className="muted">{activeLocationCount} of {scanLocations.length} in use · {total} items total</span></div>
          {locationTotals.some(({ quantity }) => quantity > 0) ? <div className="location-summary-grid">{locationTotals.map(({ location, quantity }) => {
            const percent = total ? Math.round(quantity / total * 100) : 0;
            return <div className="location-summary-card" key={location}>
              <div><strong>{location}</strong><span>{quantity} item{quantity === 1 ? '' : 's'} · {percent}%</span></div>
              <div className="location-summary-bar" role="progressbar" aria-label={`${location} share of stock`} aria-valuemin="0" aria-valuemax="100" aria-valuenow={percent}><span style={{ width: `${percent}%` }}/></div>
            </div>;
          })}</div> : <div className="empty-state"><p>Add {space.items} to see where they are stored.</p></div>}
        </section>
        <section className="location-summary category-summary" aria-labelledby="category-summary-heading">
          <div className="section-head"><div><div className="eyebrow">{space.name.toUpperCase()} MIX</div><h2 id="category-summary-heading">{space.itemTitle}s by category</h2></div><span className="muted">{activeCategoryTotals.length} of {categories.length} in use · {data.products.length} {space.items} total</span></div>
          {activeCategoryTotals.length ? <div className="location-summary-grid">{activeCategoryTotals.map(({ name, count }) => {
            const percent = data.products.length ? Math.round(count / data.products.length * 100) : 0;
            return <div className="location-summary-card" key={name}>
              <div><strong>{name}</strong><span>{count} {count === 1 ? space.item : space.items} · {percent}%</span></div>
              <div className="location-summary-bar" role="progressbar" aria-label={`${name} share of ${space.items}`} aria-valuemin="0" aria-valuemax="100" aria-valuenow={percent}><span style={{ width: `${percent}%` }}/></div>
            </div>;
          })}</div> : <div className="empty-state"><p>Add {space.items} to see your category breakdown.</p></div>}
        </section>
        {pendingScanTotal > 0 && <section className="location-summary" aria-labelledby="pending-summary-heading">
          <div className="section-head"><div><div className="eyebrow">NEEDS DETAILS</div><h2 id="pending-summary-heading">Barcodes to set up</h2></div><span className="muted">{pendingScanTotal} scan{pendingScanTotal === 1 ? '' : 's'} waiting</span></div>
          <p className="section-note">{data.pendingScans.length} barcode{data.pendingScans.length === 1 ? '' : 's'} need details before the stock counts. Open the Item list to add them.</p>
        </section>}
        <section className="recent-section" id="recent"><div className="section-head compact-head"><div><div className="eyebrow">JUST HAPPENED</div><h2>Recent activity</h2></div><span className="muted">Latest 5 updates</span></div>{latest.length ? <div className="activity-list">{latest.map(event => <button type="button" className="activity-row" key={event.id} onClick={() => {
          const product = data.products.find(item => item.id === event.productId) || data.products.find(item => item.name === event.productName);
          if (product) onEditFood(product);
        }}><span className={`activity-symbol ${event.delta >= 0 ? 'plus' : 'minus'}`}>{event.delta >= 0 ? '＋' : '−'}</span><div><strong>{event.productName}</strong><small>{event.wasteReason ? `Wasted · ${wasteReasonLabel(event.wasteReason)}` : event.source === 'scanner' ? 'Scanner' : event.source === 'setup' ? 'Initial stock' : 'Inventory update'}{event.location && ` · ${event.location}`} · {shortDate(event.at)}</small></div><b className={event.delta >= 0 ? 'delta-positive' : 'delta-negative'}>{event.delta > 0 ? '+' : ''}{event.delta}</b></button>)}</div> : <div className="activity-empty">Stock changes will show up here.</div>}</section>
        
  </>;
}
