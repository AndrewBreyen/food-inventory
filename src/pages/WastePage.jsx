import { shortDate } from '../app/constants.js';
import { pluralUnit } from '../app/formatters.js';

const itemCount = count => `${count} item${count === 1 ? '' : 's'}`;
const unitCount = (count, unit) => `${count} ${pluralUnit(unit, count)}`;

function Breakdown({ title, eyebrow, items, total, label }) {
  return <section className="waste-section" aria-labelledby={`waste-${title}-heading`}>
    <div className="section-head"><div><div className="eyebrow">{eyebrow}</div><h2 id={`waste-${title}-heading`}>{label}</h2></div><span className="muted">{itemCount(total)}</span></div>
    <div className="waste-breakdown">
      {items.map(item => <div className="waste-breakdown-row" key={item.name}>
        <div><strong>{item.name}</strong><span>{itemCount(item.count)} · {item.percent}%</span></div>
        <div className="waste-bar" role="progressbar" aria-label={`${item.name} share of wasted items`} aria-valuemin="0" aria-valuemax="100" aria-valuenow={item.percent}><span style={{ width: `${item.percent}%` }}/></div>
      </div>)}
    </div>
  </section>;
}

export function WastePage({ summary, loading, error, onRetry }) {
  if (loading && !summary) return <div className="inventory-loading" role="status"><p className="loading-note">Loading waste history…</p></div>;
  if (error && !summary) return <div className="error-banner" role="alert"><span>{error}</span><span className="error-actions"><button type="button" onClick={onRetry}>Try again</button></span></div>;
  if (!summary || !summary.total) return <div className="empty-state waste-empty"><div className="empty-illustration">🗑️</div><h3>No wasted food yet</h3><p>Use Waste mode to scan food you throw away. The reasons and totals will show here.</p></div>;

  const topReason = summary.topReason;
  const topCategory = summary.topCategory;
  return <>
    {error && <div className="error-banner" role="alert"><span>{error}</span><span className="error-actions"><button type="button" onClick={onRetry}>Try again</button></span></div>}
    <div className="stats-grid waste-stats">
      <div className="stat-card"><div className="stat-top"><span>WASTED ITEMS</span><span className="stat-icon green" aria-hidden="true">♻</span></div><strong>{summary.total}</strong><small>{summary.last30} in the last 30 days</small></div>
      <div className="stat-card"><div className="stat-top"><span>TOP REASON</span><span className="stat-icon yellow" aria-hidden="true">?</span></div><strong className="waste-stat-label">{topReason?.name || '—'}</strong><small>{topReason ? itemCount(topReason.count) : 'No waste yet'}</small></div>
      <div className="stat-card"><div className="stat-top"><span>TOP CATEGORY</span><span className="stat-icon peach" aria-hidden="true">▦</span></div><strong className="waste-stat-label">{topCategory?.name || '—'}</strong><small>{topCategory ? itemCount(topCategory.count) : 'No waste yet'}</small></div>
      <div className="stat-card"><div className="stat-top"><span>DIFFERENT FOODS</span><span className="stat-icon green" aria-hidden="true">⌕</span></div><strong>{summary.productCount}</strong><small>{summary.recent.length} recent record{summary.recent.length === 1 ? '' : 's'}</small></div>
    </div>
    <div className="waste-breakdown-grid">
      <Breakdown title="reason" eyebrow="WHY FOOD LEFT" label="By reason" items={summary.reasons} total={summary.total}/>
      <Breakdown title="category" eyebrow="WHAT GETS WASTED" label="By category" items={summary.categories} total={summary.total}/>
      <Breakdown title="location" eyebrow="WHERE IT WAS STORED" label="By location" items={summary.locations} total={summary.total}/>
    </div>
    <section className="waste-section" aria-labelledby="waste-products-heading">
      <div className="section-head"><div><div className="eyebrow">MOST WASTED</div><h2 id="waste-products-heading">Foods thrown away most</h2></div><span className="muted">Top {summary.products.length}</span></div>
      <div className="waste-list">{summary.products.map(product => <div className="waste-row" key={product.id}>
        <div><strong>{product.name}</strong><small>{product.category}</small></div>
        <b>{unitCount(product.count, product.unit)}</b>
      </div>)}</div>
    </section>
    <section className="waste-section" aria-labelledby="waste-recent-heading">
      <div className="section-head"><div><div className="eyebrow">LATEST RECORDS</div><h2 id="waste-recent-heading">Recent waste</h2></div><span className="muted">Latest {summary.recent.length}</span></div>
      <div className="waste-list">{summary.recent.map(event => <div className="waste-row" key={event.id}>
        <div>
          <strong>{event.productName}</strong>
          <small>{unitCount(event.quantity, event.unit)} · {event.reasonLabel} · {event.location}{event.note ? ` · ${event.note}` : ''} · {shortDate(event.at)}</small>
        </div>
        <time dateTime={event.at}>{event.reasonLabel}</time>
      </div>)}</div>
    </section>
  </>;
}
