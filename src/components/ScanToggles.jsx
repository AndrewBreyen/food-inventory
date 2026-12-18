export function ScanToggles({ askExpiration, setAskExpiration, askDetails, setAskDetails, busy, className = 'scan-toggles' }) {
  return <div className={className}>
    <label className="scan-toggle">
      <input type="checkbox" checked={Boolean(askExpiration)} disabled={busy} onChange={event => setAskExpiration?.(event.target.checked)} />
      <span className="scan-toggle-track" aria-hidden="true" />
      <span>Ask for expiration date</span>
    </label>
    <label className="scan-toggle">
      <input type="checkbox" checked={Boolean(askDetails)} disabled={busy} onChange={event => setAskDetails?.(event.target.checked)} />
      <span className="scan-toggle-track" aria-hidden="true" />
      <span>Ask for details for unknown items</span>
    </label>
  </div>;
}
