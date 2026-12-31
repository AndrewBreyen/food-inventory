import { useEffect, useRef, useState } from 'react';
import { isBackdropClick } from '../../app/dialog-click.js';
import { useCameraScanner } from '../../hooks/useCameraScanner.js';
import { useHardwareScanner } from '../../hooks/useHardwareScanner.js';
import { normalizeLabelCode } from '../../labels.js';
import { CameraDialog } from './CameraDialog.jsx';

// Links a printed label to an existing item in two steps. Step 1 scans the
// original item's barcode (or searches for it) without changing stock. Step 2
// scans the printed label code. The camera and a hardware scanner work in both
// steps, and the camera opens on top of this dialog so both entries are kept.
export function LinkLabelDialog({ space, products, onClose, onLink }) {
  const dialog = useRef(null);
  const [code, setCode] = useState('');
  const [query, setQuery] = useState('');
  const [productId, setProductId] = useState('');
  const [cameraOpen, setCameraOpen] = useState(false);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const normalized = normalizeLabelCode(code, { typed: true });
  const article = /^[aeiou]/i.test(space.item) ? 'an' : 'a';
  const search = query.trim().toLowerCase();
  const matches = search ? products.filter(product => `${product.name} ${product.brand || ''} ${product.barcode || ''}`.toLowerCase().includes(search)) : [];
  const selected = products.find(product => product.id === productId);

  useEffect(() => {
    const element = dialog.current;
    element.showModal();
    return () => element.close();
  }, []);

  function chooseProduct(product) {
    setProductId(product.id);
    setQuery('');
    setError('');
  }

  function acceptScannedCode(value) {
    const text = String(value || '').trim();
    if (!text) return;
    if (selected) {
      const label = normalizeLabelCode(text);
      if (label) {
        setCode(label);
        setError('');
      } else {
        setError('That is not a label code from the printed sheet.');
      }
      return;
    }
    const barcode = text.toLowerCase();
    const product = products.find(item => item.barcode && item.barcode.toLowerCase() === barcode);
    if (product) {
      chooseProduct(product);
      return;
    }
    if (normalizeLabelCode(text)) setError(`Scan the original ${space.item} barcode first, then scan the printed label code.`);
    else setError(`No ${space.item} has barcode ${text}. Add the ${space.item} first, then link a label.`);
  }

  const { openCamera } = useCameraScanner({
    onScan: codeValue => { setCameraOpen(false); acceptScannedCode(codeValue); },
    continuous: false,
    openWebCamera: () => setCameraOpen(true),
    setError,
  });
  useHardwareScanner({ onScan: codeValue => { setCameraOpen(false); acceptScannedCode(codeValue); } });

  async function submit(event) {
    event.preventDefault();
    if (saving) return;
    if (!selected) return setError(`Scan the original ${space.item} barcode first.`);
    if (!normalized) return setError('Scan or type a label code from the printed sheet.');
    setSaving(true);
    setError('');
    try {
      await onLink({ labelCode: normalized, productId: selected.id });
    } catch (failure) {
      setError(failure.message);
      setSaving(false);
    }
  }

  return <>
    <dialog ref={dialog} className="dialog link-label-dialog" aria-labelledby="link-label-title" onCancel={event => {
      event.preventDefault();
      if (!saving) onClose();
    }} onClick={event => isBackdropClick(event) && !saving && onClose()}>
      <form onSubmit={submit}>
        <div className="dialog-top">
          <div><span className="eyebrow">PRINTED LABELS</span><h2 id="link-label-title">Link a label</h2></div>
          <button type="button" className="close-btn" onClick={onClose} disabled={saving} aria-label="Close link label">×</button>
        </div>
        {!selected && <>
          <p className="muted">Step 1 of 2 · Scan the barcode on the original {space.item}. This picks the {space.item} and does not change stock.</p>
          {products.length === 0
            ? <p className="lookup-note">Add {article} {space.item} first, then link a label.</p>
            : <>
              <label>Original {space.item}
                <div className="lookup-row">
                  <input value={query} onChange={event => { setQuery(event.target.value); setError(''); }} placeholder="Scan, type a barcode, or search" aria-label={`Original ${space.item} barcode or search`} autoFocus />
                  <button type="button" className="button button-light" disabled={saving} onClick={() => openCamera()}><span aria-hidden="true">▣</span> Scan with camera</button>
                </div>
              </label>
              {search && (matches.length
                ? <div className="label-item-list" role="group" aria-label={`Choose ${article} ${space.item}`}>
                  {matches.map(product => <button type="button" key={product.id} disabled={saving} onClick={() => chooseProduct(product)}>
                    <span>{product.name}</span>
                    <small>{product.barcode ? `Barcode ${product.barcode}` : 'No barcode'} · {product.location} · {product.quantity} in stock</small>
                  </button>)}
                </div>
                : <p className="lookup-note">No {space.items} match “{query.trim()}”.</p>)}
            </>}
        </>}
        {selected && <>
          <p className="muted">Step 2 of 2 · Scan the printed label code to link it to this {space.item}. Scanning the label adds or removes that {space.item}.</p>
          <div className="link-captured-item">
            <div>
              <span className="eyebrow">ORIGINAL {space.item.toUpperCase()}</span>
              <strong>{selected.name}</strong>
              <small>{selected.barcode ? `Barcode ${selected.barcode}` : 'No barcode'} · {selected.location} · {selected.quantity} in stock</small>
            </div>
            <button type="button" className="button button-light" disabled={saving} onClick={() => { setProductId(''); setError(''); }}>Change {space.item}</button>
          </div>
          <label>Label code
            <div className="lookup-row">
              <input value={code} onChange={event => { setCode(event.target.value); setError(''); }} placeholder="e.g. K7M2-9QXA" aria-label="Label code" autoFocus />
              <button type="button" className="button button-light" disabled={saving} onClick={() => openCamera()}><span aria-hidden="true">▣</span> Scan with camera</button>
            </div>
          </label>
          {code.trim() && !normalized && <p className="lookup-note">That is not a label code from the printed sheet.</p>}
        </>}
        {error && <p className="error-banner" role="alert">{error}</p>}
        <div className="dialog-actions">
          <button type="button" className="button button-light" disabled={saving} onClick={onClose}>Cancel</button>
          <button type="submit" className="button button-primary" disabled={!normalized || !selected || saving}>{saving ? 'Linking…' : 'Link label'}</button>
        </div>
      </form>
    </dialog>
    {cameraOpen && <CameraDialog
      title={selected ? 'Scan the printed label code' : 'Scan the original item barcode'}
      onClose={() => setCameraOpen(false)}
      onScan={codeValue => { setCameraOpen(false); acceptScannedCode(codeValue); }}
    />}
  </>;
}
