import { useEffect, useRef, useState } from 'react';
import { deleteAllConfirmation } from '../../scan-commands.js';
import { spaces } from '../../spaces.js';

export function DeleteInventoryDialog({ reset, space = spaces.food, onClose, onDelete, onComplete }) {
  const dialog = useRef(null);
  const [id] = useState(() => reset.active ? reset.id : crypto.randomUUID());
  const [confirmation, setConfirmation] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [progress, setProgress] = useState('Clearing inventory…');
  const [error, setError] = useState('');

  useEffect(() => {
    const element = dialog.current;
    element.showModal();
    return () => element.close();
  }, []);

  async function submit(event) {
    event.preventDefault();
    if (deleting || confirmation !== deleteAllConfirmation) return;
    setDeleting(true);
    setError('');
    setProgress('Clearing inventory…');
    try {
      await onDelete({ confirmation, id, previousId: reset.id }, setProgress);
      dialog.current?.close();
      onComplete();
    }
    catch (error) { setError(error.message); setDeleting(false); }
  }

  return <dialog ref={dialog} className="dialog admin-dialog" aria-labelledby="delete-inventory-heading" onCancel={event => {
    event.preventDefault();
    if (!deleting) onClose();
  }}>
    <h2 id="delete-inventory-heading">Delete all inventory</h2>
    <p>This permanently deletes {space.features.waste
      ? 'every product, stock history, waste history, audit result, pending scan, expiration request, and scan replay receipt'
      : `every ${space.item}, stock history, audit result, pending scan, and scan replay receipt`}. Scanner settings are kept, and the scanner returns to Add mode.</p>
    <form onSubmit={submit}>
      <label>Type <strong>{deleteAllConfirmation}</strong> to confirm
        <input value={confirmation} onChange={event => setConfirmation(event.target.value)} autoFocus autoComplete="off" disabled={deleting}/>
      </label>
      {deleting && <p role="status">{progress}</p>}
      {error && <p className="error-banner" role="alert">{error}</p>}
      <div className="dialog-actions">
        <button type="button" className="button button-light" disabled={deleting} onClick={onClose}>Cancel</button>
        <button type="submit" className="button button-danger" disabled={deleting || confirmation !== deleteAllConfirmation}>
          {reset.active ? 'Finish deleting inventory' : 'Delete all inventory'}
        </button>
      </div>
    </form>
  </dialog>;
}

