import { useEffect, useRef } from 'react';
import { earliestExpiration, productLots } from '../../expiration.js';
import { stockLocations } from '../../locations.js';
import { spaces } from '../../spaces.js';
import { expirationDateFormat, shortDate } from '../../app/constants.js';
import { pluralUnit } from '../../app/formatters.js';
import { isBackdropClick } from '../../app/dialog-click.js';

export function ProductInfoDialog({ product, space = spaces.food, labels = [], onClose }) {
  const dialog = useRef(null);
  const lookupCode = product.catalogCode || product.barcode;
  const linkedLabels = labels.filter(label => label.productId === product.id).map(label => label.labelCode).sort();
  const storedLocations = Object.entries(stockLocations(product, space)).filter(([, quantity]) => Number(quantity) > 0);
  const expirationDate = space.features.expiration ? earliestExpiration(product) : null;
  const lots = space.features.expiration ? productLots(product) : [];

  useEffect(() => {
    const element = dialog.current;
    element.showModal();
    return () => element.close();
  }, []);

  return <dialog ref={dialog} className="dialog info-dialog" aria-labelledby="product-info-heading" onCancel={event => {
    event.preventDefault();
    onClose();
  }} onClick={event => isBackdropClick(event) && onClose()}>
    <div className="dialog-top"><div><span className="eyebrow">PRODUCT DETAILS</span><h2 id="product-info-heading">{product.name}</h2></div><button type="button" className="close-btn" onClick={onClose} aria-label="Close">×</button></div>
    <dl className="product-info-list">
      <div><dt>Brand</dt><dd>{product.brand || 'Not set'}</dd></div>
      <div><dt>Category</dt><dd>{product.category || 'Other'}</dd></div>
      <div><dt>Barcode</dt><dd><code>{product.barcode || 'Not available'}</code></dd></div>
      <div><dt>Printed labels</dt><dd>{linkedLabels.length ? linkedLabels.map((code, index) => <span key={code}>{index > 0 && ' · '}<code>{code}</code></span>) : 'None'}</dd></div>
      <div><dt>In stock</dt><dd>{Number(product.quantity || 0)} {pluralUnit(product.unit, product.quantity)}</dd></div>
      {storedLocations.length > 0 && <div><dt>Locations</dt><dd>{storedLocations.map(([location, quantity]) => `${location}: ${quantity}`).join(' · ')}</dd></div>}
      {space.features.expiration && <div><dt>Expiration</dt><dd>{expirationDate ? lots.map((lot, index) => <span key={`${lot.expirationDate}-${lot.location || space.defaultLocation}-${index}`}>{index > 0 && <br/>}{expirationDateFormat.format(new Date(`${lot.expirationDate}T00:00:00Z`))}{lots.length > 1 || lot.quantity ? ` · ${lot.quantity} ${pluralUnit(product.unit, lot.quantity)} · ${lot.location || space.defaultLocation}` : ''}</span>) : 'No date set'}</dd></div>}
      {product.createdAt && <div><dt>Added</dt><dd>{shortDate(product.createdAt)}</dd></div>}
      {product.updatedAt && <div><dt>Last updated</dt><dd>{shortDate(product.updatedAt)}</dd></div>}
    </dl>
    {space.features.lookup && lookupCode && <a className="lookup-info-link" href={`${space.lookupSite.productBase}${lookupCode}`} target="_blank" rel="noreferrer">View on {space.lookupSite.name} <span aria-hidden="true">↗</span></a>}
    <div className="dialog-actions"><button type="button" className="button button-light" onClick={onClose}>Close</button></div>
  </dialog>;
}
