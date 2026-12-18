import { useEffect, useRef } from 'react';
import { earliestExpiration, productLots } from '../../expiration.js';
import { stockLocations } from '../../locations.js';
import { expirationDateFormat, shortDate } from '../../app/constants.js';
import { isBackdropClick } from '../../app/dialog-click.js';

export function ProductInfoDialog({ product, onClose }) {
  const dialog = useRef(null);
  const offCode = product.catalogCode || product.barcode;
  const storedLocations = Object.entries(stockLocations(product)).filter(([, quantity]) => Number(quantity) > 0);
  const expirationDate = earliestExpiration(product);
  const lots = productLots(product);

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
      <div><dt>In stock</dt><dd>{Number(product.quantity || 0)} {product.unit || 'item'}{Number(product.quantity || 0) === 1 ? '' : 's'}</dd></div>
      {storedLocations.length > 0 && <div><dt>Locations</dt><dd>{storedLocations.map(([location, quantity]) => `${location}: ${quantity}`).join(' · ')}</dd></div>}
      <div><dt>Expiration</dt><dd>{expirationDate ? lots.map((lot, index) => <span key={`${lot.expirationDate}-${lot.location || 'Cabinets'}-${index}`}>{index > 0 && <br/>}{expirationDateFormat.format(new Date(`${lot.expirationDate}T00:00:00Z`))}{lots.length > 1 || lot.quantity ? ` · ${lot.quantity} ${product.unit || 'item'}${lot.quantity === 1 ? '' : 's'} · ${lot.location || 'Cabinets'}` : ''}</span>) : 'No date set'}</dd></div>
      {product.createdAt && <div><dt>Added</dt><dd>{shortDate(product.createdAt)}</dd></div>}
      {product.updatedAt && <div><dt>Last updated</dt><dd>{shortDate(product.updatedAt)}</dd></div>}
    </dl>
    {offCode && <a className="off-info-link" href={`https://world.openfoodfacts.org/product/${offCode}`} target="_blank" rel="noreferrer">View on Open Food Facts <span aria-hidden="true">↗</span></a>}
    <div className="dialog-actions"><button type="button" className="button button-light" onClick={onClose}>Close</button></div>
  </dialog>;
}
