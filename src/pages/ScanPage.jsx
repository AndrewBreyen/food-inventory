export function ScanPage({ scanner, form, locations, audit, expiration }) {
  const {
    cloudAuth, saving: savingScanner, settings: scannerSettings, label: scannerLabel, action,
    busy: scannerBusy, chooseMode, auditing, settingExpiration, disabled: scanDisabled,
    scanLabel, rememberedLocation,
  } = scanner;
  const { open: manualBarcodeOpen, setOpen: setManualBarcodeOpen, inputRef, barcode, setBarcode, submit: submitScan, submitDisabled } = form;
  const { list: scanLocations, destination: activeDestination, openDialog, expiration: expirationLocation, setExpiration: setExpirationLocation } = locations;
  const { feedError: auditFeedError, scans: auditScans, misses: auditMisses, dateFormat: auditDate } = audit;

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
                <button className={action === 'add' ? 'selected' : ''} aria-pressed={action === 'add'} disabled={scannerBusy} onClick={() => chooseMode('add')}>＋ Add</button>
                <button className={action === 'remove' ? 'selected remove-selected' : ''} aria-pressed={action === 'remove'} disabled={scannerBusy} onClick={() => chooseMode('remove')}>− Remove</button>
                <button className={auditing ? 'selected' : ''} aria-pressed={auditing} disabled={scannerBusy} onClick={() => chooseMode('audit')}>Audit</button>
                <button className={settingExpiration ? 'selected' : ''} aria-pressed={settingExpiration} disabled={scannerBusy} onClick={() => chooseMode('expiration')}>Expiration</button>
              </div>
              <button className="button button-camera" disabled={scanDisabled} onClick={() => openDialog({ type: 'camera' })}><span aria-hidden="true">▣</span> Camera</button>
            </div>
          </div>
          {action === 'add' && <div className="scan-destination" role="group" aria-label="Add scans to">
            <span>Add to</span>
            <div>
              {scanLocations.map(location => <button type="button" key={location} aria-pressed={activeDestination === location} disabled={scannerBusy} onClick={() => chooseMode('add', location)}>{location}</button>)}
            </div>
          </div>}
          {settingExpiration && <>
            <div className="scan-destination" role="group" aria-label="Storage location for new foods">
              <span>Add to</span>
              <div>
                {scanLocations.map(location => <button type="button" key={location} aria-pressed={expirationLocation === location} disabled={scannerBusy} onClick={() => setExpirationLocation(location)}>{location}</button>)}
              </div>
            </div>
          </>}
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
              ? activeDestination ? `Keep scanning to add items to ${activeDestination}.` : 'Choose Fridge, Freezer, or Cabinets before scanning.'
              : auditing ? 'Each scan appears below with its inventory match.'
                : settingExpiration
                  ? expiration.error ? 'Could not load expiration scans.' : 'Scan a product to open its expiration date picker.'
                  : rememberedLocation ? `Add mode resumes in ${rememberedLocation}.` : 'Scan a barcode to remove one item.'}</div>
        </section>
        {settingExpiration && <section className="pending-box expiration-queue" aria-labelledby="expiration-queue-heading">
          <div className="expiration-queue-heading"><h3 id="expiration-queue-heading">Expiration scans</h3><span>{expiration.requests.length}</span></div>
          {expiration.error ? <p role="status">Could not load expiration scans.</p> : expiration.requests.length
            ? <ul>{expiration.requests.map(request => <li key={request.id}>
              <div><strong>{request.productName || request.barcode}</strong><small>{request.productName && request.barcode} · {expiration.shortDate(request.lastScannedAt || request.requestedAt)}</small></div>
              <button type="button" className="button button-light" onClick={() => expiration.open(request)}>Review</button>
            </li>)}</ul>
            : <p>No expiration scans waiting.</p>}
        </section>}
        {auditing && <section className="audit-feed" aria-labelledby="audit-feed-heading">
          <div className="audit-feed-header">
            <h3 id="audit-feed-heading">Recent audit scans</h3>
            <span role="status">{auditFeedError
              ? cloudAuth ? 'Could not refresh scans. Retrying…' : 'Could not load recent scans.'
              : 'Updates automatically'}</span>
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
                <time dateTime={lastSeenAt}>{expiration.shortDate(lastSeenAt)}</time>
              </li>)}
            </ul>
          </> : <p>No missing barcodes reported.</p>}
        </section>}
        
  </>;
}
