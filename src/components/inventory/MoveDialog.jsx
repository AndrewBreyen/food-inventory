import { useEffect, useRef, useState } from 'react';
import { isBackdropClick } from '../../app/dialog-click.js';
import { pluralUnit } from '../../app/formatters.js';

// Moves all the stock in one row to another place in one step.
export function MoveDialog({ product, locations, onClose, onMove }) {
  const dialog = useRef(null);
  const [moving, setMoving] = useState('');
  const [error, setError] = useState('');
  const others = locations.filter(location => location !== product.location);

  useEffect(() => {
    const element = dialog.current;
    element.showModal();
    return () => element.close();
  }, []);

  async function move(location) {
    if (moving) return;
    setMoving(location);
    setError('');
    try { await onMove(product, location); }
    catch (failure) { setError(failure.message); }
    finally { setMoving(''); }
  }

  return <dialog ref={dialog} className="dialog move-dialog" aria-labelledby="move-heading" onCancel={event => {
    event.preventDefault();
    if (!moving) onClose();
  }} onClick={event => isBackdropClick(event) && !moving && onClose()}>
    <div className="dialog-top"><div><span className="eyebrow">CHANGE LOCATION</span><h2 id="move-heading">Move {product.name}</h2></div><button type="button" className="close-btn" onClick={onClose} disabled={Boolean(moving)} aria-label="Close">×</button></div>
    <p className="muted">Move all {product.quantity} {pluralUnit(product.unit, product.quantity)} from {product.location} to another place.</p>
    {others.length ? <div className="move-choices">{others.map(location => <button type="button" className="button button-light" key={location} disabled={Boolean(moving)} onClick={() => move(location)}>{moving === location ? 'Moving…' : location}</button>)}</div>
      : <p className="lookup-note">There is no other location to move to.</p>}
    {error && <p className="error-banner" role="alert">{error}</p>}
    <div className="dialog-actions"><button type="button" className="button button-light" disabled={Boolean(moving)} onClick={onClose}>Cancel</button></div>
  </dialog>;
}
