import { useEffect, useRef, useState } from 'react';
import { isBackdropClick } from '../../app/dialog-click.js';
import { wasteReasons } from '../../waste.js';

export function WasteDialog({ prompt, onClose, onConfirm }) {
  const dialog = useRef(null);
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const [quantity, setQuantity] = useState(1);
  const maxQuantity = Math.max(1, Number(prompt.quantity) || 1);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [requestId] = useState(() => crypto.randomUUID());

  useEffect(() => {
    const element = dialog.current;
    element.showModal();
    return () => element.close();
  }, []);

  async function submit(event) {
    event.preventDefault();
    if (!reason || saving) return;
    setSaving(true);
    setError('');
    try {
      await onConfirm({ reason, note: reason === 'other' ? note.trim() : undefined, quantity, requestId });
    } catch (failure) {
      setError(failure.message);
      setSaving(false);
    }
  }

  return <dialog ref={dialog} className="dialog waste-dialog" aria-labelledby="waste-dialog-title" onCancel={event => {
    event.preventDefault();
    if (!saving) onClose();
  }} onClick={event => isBackdropClick(event) && !saving && onClose()}>
    <form onSubmit={submit}>
      <div className="dialog-top">
        <div><span className="eyebrow">WASTE MODE</span><h2 id="waste-dialog-title">Why are you wasting?</h2></div>
        <button type="button" className="close-btn" onClick={onClose} disabled={saving} aria-label="Close waste dialog">×</button>
      </div>
      <div className="waste-product"><strong>{prompt.productName}</strong><span>{prompt.location} · {prompt.quantity} in stock</span></div>
      <p className="muted">The item leaves your inventory when you save.</p>
      {maxQuantity > 1 && <div className="waste-quantity" role="group" aria-label="How many to waste">
        <label>How many?<select value={quantity} disabled={saving} onChange={event => setQuantity(Number(event.target.value))}>
          {Array.from({ length: maxQuantity }, (_, index) => index + 1).map(value => <option key={value} value={value}>{value}</option>)}
        </select></label>
        <button type="button" className="waste-all" aria-pressed={quantity === maxQuantity} disabled={saving} onClick={() => setQuantity(maxQuantity)}>Waste all</button>
      </div>}
      <div className="waste-reasons" role="group" aria-label="Waste reason">
        {wasteReasons.map(item => <button type="button" key={item.id} className="waste-reason" aria-pressed={reason === item.id} disabled={saving} onClick={() => setReason(item.id)}>{item.label}</button>)}
      </div>
      {reason === 'other' && <label>Note (optional)<input value={note} maxLength={200} disabled={saving} onChange={event => setNote(event.target.value)} placeholder="What happened?" /></label>}
      {error && <p className="error-banner" role="alert">{error}</p>}
      <div className="dialog-actions">
        <button type="button" className="button button-light" disabled={saving} onClick={onClose}>Cancel</button>
        <button type="submit" className="button button-primary" disabled={!reason || saving}>{saving ? 'Saving…' : quantity > 1 ? `Waste ${quantity} items` : 'Waste item'}</button>
      </div>
    </form>
  </dialog>;
}
