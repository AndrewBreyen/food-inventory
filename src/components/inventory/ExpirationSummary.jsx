import { useState } from 'react';
import { expiredItemsPageSize, paginateExpiredItems } from '../../expired-pagination.js';
import { expirationDateFormat } from '../../app/constants.js';
import { pluralUnit } from '../../app/formatters.js';
import { expirationRows } from '../../app/inventory-view.js';

export function ExpirationSummary({ products, onEdit, coverage = '' }) {
  const [expiredPage, setExpiredPage] = useState(0);
  const { expired, expiring } = expirationRows(products);
  const { items: visibleExpired, page: activeExpiredPage, pageCount } = paginateExpiredItems(expired, expiredPage);
  const entries = (items, expiredList) => items.length ? items.map(({ product, days, quantity, dates }) => {
    const dateText = dates.map(date => expirationDateFormat.format(new Date(`${date}T00:00:00Z`))).join(' · ');
    return <div className="expiration-item-row" key={product.id}>
      <button type="button" className="expiration-item" onClick={() => onEdit(product)}>
        <span><strong>{product.name}</strong><small>{quantity} {pluralUnit(product.unit, quantity)}{product.location ? ` · ${product.location}` : ''}</small></span>
        <span className={`expiration-label ${expiredList ? 'expired' : ''}`}>{days < 0 ? `Expired ${Math.abs(days)} day${Math.abs(days) === 1 ? '' : 's'} ago` : days === 0 ? 'Expires today' : days === 1 ? 'Expires tomorrow' : `Expires in ${days} days`}<small>{dateText}</small></span>
      </button>
    </div>;
  }) : <p className="expiration-empty">Nothing {expiredList ? 'expired' : 'expiring within 7 days'}.</p>;
  return <section className="expiration-summary" aria-labelledby="expiration-summary-heading">
    <div className="section-head"><div><div className="eyebrow">USE IT SOON</div><h2 id="expiration-summary-heading">Expired and expiring</h2></div><span className="muted">{coverage}</span></div>
    <div className="expiration-summary-grid">
      <div><h3>Expired <span>{expired.length}</span></h3>{entries(visibleExpired, true)}{pageCount > 1 && <nav className="expiration-pagination" aria-label="Expired items pages">
        <button type="button" className="button button-light" disabled={activeExpiredPage === 0} onClick={() => setExpiredPage(activeExpiredPage - 1)}>Previous</button>
        <span>Showing {activeExpiredPage * expiredItemsPageSize + 1}–{Math.min((activeExpiredPage + 1) * expiredItemsPageSize, expired.length)} of {expired.length}</span>
        <button type="button" className="button button-light" disabled={activeExpiredPage >= pageCount - 1} onClick={() => setExpiredPage(activeExpiredPage + 1)}>Next</button>
      </nav>}</div>
      <div><h3>Expiring soon <span>{expiring.length}</span></h3>{entries(expiring, false)}</div>
    </div>
  </section>;
}
