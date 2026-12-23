import { useEffect, useRef } from 'react';
import { isBackdropClick } from '../app/dialog-click.js';
import { scannerModeOptions } from '../scan-commands.js';
import { spaces } from '../spaces.js';
import { ScanToggles } from './ScanToggles.jsx';

export function ScannerModeDialog({ space = spaces.food, action, destination, locations, busy, onChoose, onClose, askExpiration = false, setAskExpiration, askDetails = true, setAskDetails }) {
  const dialog = useRef(null);
  const otherModes = scannerModeOptions.filter(option => option.id !== 'add' && (space.features.waste || option.id !== 'waste'));
  useEffect(() => {
    const element = dialog.current;
    element.showModal();
    return () => element.close();
  }, []);

  function choose(mode, location) {
    if (busy) return;
    onClose();
    onChoose(mode, location);
  }

  return <dialog ref={dialog} className="dialog scanner-mode-dialog" aria-labelledby="scanner-mode-title" onCancel={event => {
    event.preventDefault();
    onClose();
  }} onClick={event => isBackdropClick(event) && onClose()}>
    <div className="dialog-top"><h2 id="scanner-mode-title">Scanner mode</h2><button type="button" className="close-btn" onClick={onClose} aria-label="Close scanner mode">×</button></div>
    <p className="muted">Choose what each scan does.</p>
    <div className="mode-menu">
      <div className="mode-group" role="group" aria-label="Add scans to">
        <span className="mode-label">＋ ADD TO</span>
        <div className="mode-locations">
          {locations.map(location => <button type="button" key={location} aria-pressed={action === 'add' && destination === location} disabled={busy} onClick={() => choose('add', location)}>{location}</button>)}
        </div>
        {action === 'add' && <ScanToggles className="scan-toggles mode-toggles" busy={busy} askExpiration={askExpiration} setAskExpiration={setAskExpiration} askDetails={askDetails} setAskDetails={setAskDetails} showExpiration={space.features.expiration} />}
      </div>
      {otherModes.map(option => <button type="button" key={option.id} className="mode-choice" aria-pressed={action === option.id} disabled={busy} onClick={() => choose(option.id)}>{option.buttonLabel}</button>)}
    </div>
  </dialog>;
}
