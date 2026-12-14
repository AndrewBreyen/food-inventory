import { ExpirationSummary } from '../components/inventory/ExpirationSummary.jsx';

export function DashboardPage({ data, stats, view, onUseOne }) {
  const {
    total, low, pendingScanTotal, locationTotals, activeCategoryTotals,
    activeLocationCount, datedFoods, expirationStats,
  } = stats;
  const { scanLocations, categories, latest, shortDate, onEditFood } = view;

  return <>

        <div className="stats-grid">
          <div className="stat-card"><div className="stat-top"><span>ITEMS IN STOCK</span><span className="stat-icon green">▤</span></div><strong>{total}</strong><small>across {data.products.length} different food{data.products.length === 1 ? '' : 's'}</small></div>
          <div className="stat-card"><div className="stat-top"><span>FOODS TRACKED</span><span className="stat-icon yellow">◉</span></div><strong>{data.products.length}</strong><small>in {activeCategoryTotals.length} of {categories.length} categories</small></div>
          <div className="stat-card"><div className="stat-top"><span>RUNNING LOW</span><span className="stat-icon peach">⌄</span></div><strong>{low}</strong><small>{low ? '2 or fewer items in stock' : 'all foods have more than 2'}</small></div>
          <div className="stat-card"><div className="stat-top"><span>EXPIRING SOON</span><span className="stat-icon yellow">◷</span></div><strong>{expirationStats.expiring}</strong><small>{expirationStats.expired} already expired</small></div>
        </div>
        <ExpirationSummary
          products={data.products}
          onEdit={onEditFood}
          onUseOne={onUseOne}
          coverage={data.products.length ? `${datedFoods} of ${data.products.length} foods have a date` : ''}
        />
        <section className="location-summary" aria-labelledby="location-summary-heading">
          <div className="section-head"><div><div className="eyebrow">WHERE IT’S STORED</div><h2 id="location-summary-heading">Stock by location</h2></div><span className="muted">{activeLocationCount} of {scanLocations.length} in use · {total} items total</span></div>
          {locationTotals.some(({ quantity }) => quantity > 0) ? <div className="location-summary-grid">{locationTotals.map(({ location, quantity }) => {
            const percent = total ? Math.round(quantity / total * 100) : 0;
            return <div className="location-summary-card" key={location}>
              <div><strong>{location}</strong><span>{quantity} item{quantity === 1 ? '' : 's'} · {percent}%</span></div>
              <div className="location-summary-bar" role="progressbar" aria-label={`${location} share of stock`} aria-valuemin="0" aria-valuemax="100" aria-valuenow={percent}><span style={{ width: `${percent}%` }}/></div>
            </div>;
          })}</div> : <div className="empty-state"><p>Add foods to see where they are stored.</p></div>}
        </section>
        <section className="location-summary category-summary" aria-labelledby="category-summary-heading">
          <div className="section-head"><div><div className="eyebrow">FOOD MIX</div><h2 id="category-summary-heading">Foods by category</h2></div><span className="muted">{activeCategoryTotals.length} of {categories.length} in use · {data.products.length} foods total</span></div>
          {activeCategoryTotals.length ? <div className="location-summary-grid">{activeCategoryTotals.map(({ name, count }) => {
            const percent = data.products.length ? Math.round(count / data.products.length * 100) : 0;
            return <div className="location-summary-card" key={name}>
              <div><strong>{name}</strong><span>{count} food{count === 1 ? '' : 's'} · {percent}%</span></div>
              <div className="location-summary-bar" role="progressbar" aria-label={`${name} share of foods`} aria-valuemin="0" aria-valuemax="100" aria-valuenow={percent}><span style={{ width: `${percent}%` }}/></div>
            </div>;
          })}</div> : <div className="empty-state"><p>Add foods to see your category breakdown.</p></div>}
        </section>
        {pendingScanTotal > 0 && <section className="location-summary" aria-labelledby="pending-summary-heading">
          <div className="section-head"><div><div className="eyebrow">NEEDS DETAILS</div><h2 id="pending-summary-heading">Barcodes to set up</h2></div><span className="muted">{pendingScanTotal} scan{pendingScanTotal === 1 ? '' : 's'} waiting</span></div>
          <div className="empty-state"><p>{data.pendingScans.length} barcode{data.pendingScans.length === 1 ? '' : 's'} need a product before the stock counts. Open the Item list to add the details.</p></div>
        </section>}
        <section className="recent-section" id="recent"><div className="section-head compact-head"><div><div className="eyebrow">JUST HAPPENED</div><h2>Recent activity</h2></div><span className="muted">Latest 5 updates</span></div>{latest.length ? <div className="activity-list">{latest.map(event => <button type="button" className="activity-row" key={event.id} onClick={() => {
          const product = data.products.find(item => item.id === event.productId) || data.products.find(item => item.name === event.productName);
          if (product) onEditFood(product);
        }}><span className={`activity-symbol ${event.delta >= 0 ? 'plus' : 'minus'}`}>{event.delta >= 0 ? '＋' : '−'}</span><div><strong>{event.productName}</strong><small>{event.source === 'scanner' ? 'Scanner' : event.source === 'setup' ? 'Initial stock' : 'Inventory update'}{event.location && ` · ${event.location}`} · {shortDate(event.at)}</small></div><b className={event.delta >= 0 ? 'delta-positive' : 'delta-negative'}>{event.delta > 0 ? '+' : ''}{event.delta}</b></button>)}</div> : <div className="activity-empty">Stock changes will show up here.</div>}</section>
        
  </>;
}
