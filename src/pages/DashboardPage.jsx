import { ExpirationSummary } from '../components/inventory/ExpirationSummary.jsx';

export function DashboardPage({ data, stats, view }) {
  const {
    total, activeLocationCount, low, expirationStats, expirationCoverage, datedFoods,
    pendingScanTotal, locationTotals, activeCategoryTotals,
  } = stats;
  const { scanLocations, categories, latest, shortDate, onEditFood } = view;

  return <>

        <div className="stats-grid">
          <div className="stat-card"><div className="stat-top"><span>ITEMS IN STOCK</span><span className="stat-icon green">▤</span></div><strong>{total}</strong><small>across {data.products.length} foods</small></div>
          <div className="stat-card"><div className="stat-top"><span>FOODS TRACKED</span><span className="stat-icon yellow">◉</span></div><strong>{data.products.length}</strong><small>unique products</small></div>
          <div className="stat-card"><div className="stat-top"><span>LOCATIONS IN USE</span><span className="stat-icon green">⌖</span></div><strong>{activeLocationCount} / {scanLocations.length}</strong><small>locations holding stock</small></div>
          <div className="stat-card"><div className="stat-top"><span>CATEGORIES IN USE</span><span className="stat-icon yellow">▦</span></div><strong>{activeCategoryTotals.length} / {categories.length}</strong><small>categories with foods</small></div>
          <div className="stat-card"><div className="stat-top"><span>RUNNING LOW</span><span className="stat-icon peach">⌄</span></div><strong>{low}</strong><small>{low ? '2 or fewer items in stock' : 'all foods have more than 2'}</small></div>
          <div className="stat-card"><div className="stat-top"><span>EXPIRED</span><span className="stat-icon peach">!</span></div><strong>{expirationStats.expired}</strong><small>foods past their date</small></div>
          <div className="stat-card"><div className="stat-top"><span>EXPIRING SOON</span><span className="stat-icon yellow">◷</span></div><strong>{expirationStats.expiring}</strong><small>within the next 7 days</small></div>
          <div className="stat-card"><div className="stat-top"><span>EXPIRATION COVERAGE</span><span className="stat-icon green">◷</span></div><strong>{expirationCoverage}%</strong><small>{datedFoods} of {data.products.length} foods have a date</small></div>
          <div className="stat-card"><div className="stat-top"><span>PENDING BARCODES</span><span className="stat-icon green">⌕</span></div><strong>{data.pendingScans.length}</strong><small>{pendingScanTotal} scan{pendingScanTotal === 1 ? '' : 's'} waiting for details</small></div>
        </div>
        <section className="location-summary" aria-labelledby="location-summary-heading">
          <div className="section-head"><div><div className="eyebrow">WHERE IT’S STORED</div><h2 id="location-summary-heading">Stock by location</h2></div><span className="muted">{total} items total</span></div>
          <div className="location-summary-grid">{locationTotals.map(({ location, quantity }) => {
            const percent = total ? Math.round(quantity / total * 100) : 0;
            return <div className="location-summary-card" key={location}>
              <div><strong>{location}</strong><span>{quantity} item{quantity === 1 ? '' : 's'} · {percent}%</span></div>
              <div className="location-summary-bar" role="progressbar" aria-label={`${location} share of stock`} aria-valuemin="0" aria-valuemax="100" aria-valuenow={percent}><span style={{ width: `${percent}%` }}/></div>
            </div>;
          })}</div>
        </section>
        <section className="location-summary category-summary" aria-labelledby="category-summary-heading">
          <div className="section-head"><div><div className="eyebrow">FOOD MIX</div><h2 id="category-summary-heading">Foods by category</h2></div><span className="muted">{data.products.length} foods total</span></div>
          {activeCategoryTotals.length ? <div className="location-summary-grid">{activeCategoryTotals.map(({ name, count }) => {
            const percent = data.products.length ? Math.round(count / data.products.length * 100) : 0;
            return <div className="location-summary-card" key={name}>
              <div><strong>{name}</strong><span>{count} food{count === 1 ? '' : 's'} · {percent}%</span></div>
              <div className="location-summary-bar" role="progressbar" aria-label={`${name} share of foods`} aria-valuemin="0" aria-valuemax="100" aria-valuenow={percent}><span style={{ width: `${percent}%` }}/></div>
            </div>;
          })}</div> : <div className="empty-state"><p>Add foods to see your category breakdown.</p></div>}
        </section>
        <ExpirationSummary products={data.products} onEdit={onEditFood}/>
        <section className="recent-section" id="recent"><div className="section-head compact-head"><div><div className="eyebrow">JUST HAPPENED</div><h2>Recent activity</h2></div><span className="muted">Latest 5 updates</span></div>{latest.length ? <div className="activity-list">{latest.map(event => <div className="activity-row" key={event.id}><span className={`activity-symbol ${event.delta >= 0 ? 'plus' : 'minus'}`}>{event.delta >= 0 ? '＋' : '−'}</span><div><strong>{event.productName}</strong><small>{event.source === 'scanner' ? 'Scanner' : event.source === 'setup' ? 'Initial stock' : 'Inventory update'}{event.location && ` · ${event.location}`} · {shortDate(event.at)}</small></div><b className={event.delta >= 0 ? 'delta-positive' : 'delta-negative'}>{event.delta > 0 ? '+' : ''}{event.delta}</b></div>)}</div> : <div className="activity-empty">Stock changes will show up here.</div>}</section>
        
  </>;
}
