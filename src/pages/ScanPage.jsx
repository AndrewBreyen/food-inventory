import { scannerModeOptions } from '../scan-commands.js';
import { formatList, spaces } from '../spaces.js';
import { ScanToggles } from '../components/ScanToggles.jsx';

export function ScanPage({ scanner, form, locations, audit, space = spaces.food, labels }) {
  const {
    cloudAuth, saving: savingScanner, settings: scannerSettings, label: scannerLabel, action,
    busy: scannerBusy, chooseMode, auditing, disabled: scanDisabled,
    scanLabel, rememberedLocation, askExpiration = false, setAskExpiration,
    askDetails = true, setAskDetails,
  } = scanner;
  const { open: manualBarcodeOpen, setOpen: setManualBarcodeOpen, inputRef, barcode, setBarcode, submit: submitScan, submitDisabled } = form;
  const { list: scanLocations, destination: activeDestination, openDialog } = locations;
  const { feedError: auditFeedError, feedPaused: auditFeedPaused, scans: auditScans, misses: auditMisses, dateFormat: auditDate, shortDate } = audit;
  const modeOptions = scannerModeOptions.filter(option => space.features.waste || option.id !== 'waste');
  const locationsText = formatList(scanLocations);

  return <>

        <section className="scan-panel">
          <div className="scan-header">
            <div className="scan-copy">
              <div className="scan-icon" aria-hidden="true">⌕</div>
              <div>
                <h2>Quick scan</h2>
                <p role="status">{!cloudAuth
                  ? 'Use Camera or your barcode scanner.'
                  : savingScanner ? 'Setting scanner mode…'
                    : !scannerSettings ? 'Checking scanner mode…'
                      : `Scanner · ${scannerLabel}`}</p>
              </div>
            </div>
            <div className="scan-actions">
              <div className="segmented" role="group" aria-label="Scan action">
                {modeOptions.map(option => {
                  const active = action === option.id;
                  const className = active ? (option.id === 'remove' ? 'selected remove-selected' : 'selected') : '';
                  return <button key={option.id} className={className} aria-pressed={active} disabled={scannerBusy} onClick={() => chooseMode(option.id)}>{option.buttonLabel}</button>;
                })}
              </div>
            </div>
          </div>
          {action === 'add' && <div className="scan-destination" role="group" aria-label="Add scans to">
            <span>Add to</span>
            <div>
              {scanLocations.map(location => <button type="button" key={location} aria-pressed={activeDestination === location} disabled={scannerBusy} onClick={() => chooseMode('add', location)}>{location}</button>)}
            </div>
          </div>}
          {action === 'add' && <ScanToggles busy={scannerBusy} askExpiration={askExpiration} setAskExpiration={setAskExpiration} askDetails={askDetails} setAskDetails={setAskDetails} showExpiration={space.features.expiration} />}
          <button type="button" className="button button-light manual-entry-toggle" aria-expanded={manualBarcodeOpen} onClick={() => setManualBarcodeOpen(open => !open)}>
            {manualBarcodeOpen ? 'Hide barcode entry' : 'Enter barcode'}
          </button>
          {manualBarcodeOpen && <form className="scan-form" onSubmit={submitScan}>
            <span className="input-scan-icon" aria-hidden="true">⌕</span>
            <input ref={inputRef} value={barcode} onChange={e => setBarcode(e.target.value)} placeholder="Scan barcode or type it here…" aria-label="Barcode" />
            <button type="submit" className="button button-dark" disabled={submitDisabled}>{scanLabel} <span aria-hidden="true">↗</span></button>
          </form>}
          <div className="scan-hint">{savingScanner
            ? 'Wait for the scanner mode to update before scanning.'
            : action === 'add'
              ? activeDestination
                ? `Keep scanning to add items to ${activeDestination}.${space.features.expiration && askExpiration ? ' Each scan opens its expiration date form.' : ''}${askDetails ? '' : ' Unknown items go to the pending queue.'}`
                : `Choose ${locationsText} before scanning.`
              : action === 'waste' ? 'Scan a barcode to record why a food was wasted.'
                : auditing ? 'Each scan appears below with its inventory match.'
                  : rememberedLocation ? `Add mode resumes in ${rememberedLocation}.` : 'Scan a barcode to remove one item.'}</div>
        </section>
        <section className="scan-tools-section" aria-label="Scan tools">
          <h3 className="scan-tools-heading">Scan tools</h3>
          <div className="scan-tools">
            <button className="button button-camera" disabled={scanDisabled} onClick={() => openDialog({ type: 'camera' })}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8h3l1.5-2h7L17 8h3a1 1 0 0 1 1 1v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V9a1 1 0 0 1 1-1Z"/><circle cx="12" cy="13" r="3.2"/></svg> Camera</button>
            <button type="button" className="button button-camera link-label-button" disabled={scannerBusy} onClick={() => labels?.open()}><span aria-hidden="true">🏷</span> Link label</button>
          </div>
        </section>
        {auditing && <section className="audit-feed" aria-labelledby="audit-feed-heading">
          <div className="audit-feed-header">
            <h3 id="audit-feed-heading">Recent audit scans</h3>
            <span role="status">{auditFeedError
              ? cloudAuth ? 'Could not refresh scans. Retrying…' : 'Could not load recent scans.'
              : auditFeedPaused ? 'Paused after no activity' : 'Updates automatically'}</span>
            <button type="button" className="button button-light" disabled={scannerBusy} onClick={() => chooseMode('stop_audit')}>
              Stop audit
            </button>
          </div>
          <p>Stopping clears this audit’s Found and Missing results.</p>
          {auditScans.length ? <ol aria-live="polite">
            {auditScans.map(scan => <li key={scan.id}>
              <div className="audit-feed-product">
                {scan.productName && <strong>{scan.productName}</strong>}
                <code>{scan.barcode}</code>
              </div>
              <span className={scan.matched ? 'audit-found' : 'audit-missing'}>{scan.matched ? 'Found' : 'Missing'}</span>
              <time dateTime={scan.at}>{auditDate.format(new Date(scan.at))}</time>
            </li>)}
          </ol> : <p>Waiting for a scan.</p>}
        </section>}
        {(auditing || auditMisses.length > 0) && <section className="pending-box audit-report" aria-labelledby="audit-heading">
          <h3 id="audit-heading">Missing from inventory</h3>
          {auditMisses.length > 0 ? <>
            <p>Barcodes that were missing when audited.</p>
            <ul aria-live="polite">
              {auditMisses.map(({ barcode, count, lastSeenAt }) => <li key={barcode}>
                <code>{barcode}</code>
                <span>{count} scan{count === 1 ? '' : 's'}</span>
                <time dateTime={lastSeenAt}>{shortDate(lastSeenAt)}</time>
              </li>)}
            </ul>
          </> : <p>No missing barcodes reported.</p>}
        </section>}
        
  </>;
}
