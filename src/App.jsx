import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api, canRetryRequest, cloudAuth, wait } from './services/api.js';
import { appPages, auditDate, categories, daysUntilExpiration, expirationDateFormat, pageFromPath, pageUrl, shortDate } from './app/constants.js';
import { foodEmoji, stockSummary } from './app/formatters.js';
import { scanLocations, stockLocations } from './locations.js';
import { auditFeedLimit, auditScanLifetimeMs, inventoryResetBatchSize, legacyAuditId, scanModes, testScanBarcode } from './scan-commands.js';
import { expirationQueueOrder } from './expiration.js';
import { InventoryGate } from './inventory-gate.js';
import { Brand } from './components/Brand.jsx';
import { ScanPage } from './pages/ScanPage.jsx';
import { DashboardPage } from './pages/DashboardPage.jsx';
import { ItemListPage } from './pages/ItemListPage.jsx';
import { ProfilePage } from './pages/ProfilePage.jsx';
import { ProductDialog } from './components/inventory/ProductDialog.jsx';
import { ProductInfoDialog } from './components/inventory/ProductInfoDialog.jsx';
import { DeleteInventoryDialog } from './components/inventory/DeleteInventoryDialog.jsx';
import { CameraDialog } from './components/scanning/CameraDialog.jsx';

function LoadingCards() {
  return <div className="loading-cards" role="status" aria-live="polite">
    <div className="stats-grid">
      {[0, 1, 2, 3].map(card => <div className="stat-card loading-card" key={card}>
        <span className="loading-bar short"/><span className="loading-bar tall"/><span className="loading-bar wide"/>
      </div>)}
    </div>
    <section className="inventory-section">
      <div className="section-head"><div><div className="eyebrow">THE SHELVES</div><h2>Your foods</h2></div></div>
      <div className="product-list">
        {[0, 1, 2].map(row => <div className="product-row loading-row" key={row}>
          <div className="food-cell"><span className="loading-bar square"/><div className="food-content"><span className="loading-bar wide"/><span className="loading-bar short"/></div></div>
          <span className="loading-bar small"/>
        </div>)}
      </div>
    </section>
    <p className="loading-note">Loading your inventory…</p>
  </div>;
}

export function App({ signedInEmail, onSignOut }) {
  const [page, setPage] = useState(() => pageFromPath(window.location.pathname));
  const [data, setData] = useState({ products: [], events: [], pendingScans: [] });
  const [inventoryReady, setInventoryReady] = useState(false);
  const [initialLoadError, setInitialLoadError] = useState('');
  const [menuOpen, setMenuOpen] = useState(false);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('All foods');
  const [sortOrder, setSortOrder] = useState('name');
  const [locationFilter, setLocationFilter] = useState('');
  const [scannerSettings, setScannerSettings] = useState(() => cloudAuth ? null : { mode: 'add' });
  const [expirationLocation, setExpirationLocation] = useState('Cabinets');
  const [savingScanner, setSavingScanner] = useState(false);
  const [clearingPendingScans, setClearingPendingScans] = useState(false);
  const [manualBarcodeOpen, setManualBarcodeOpen] = useState(false);
  const [barcode, setBarcode] = useState('');
  const [dialog, setDialog] = useState(null);
  const [toast, setToast] = useState('');
  const [toastKey, setToastKey] = useState(0);
  const [scannerPopup, setScannerPopup] = useState(null);
  const [audit, setAudit] = useState({ auditId: legacyAuditId, auditScans: [], auditMisses: [] });
  const [auditFeedError, setAuditFeedError] = useState(false);
  const [expirationRequests, setExpirationRequests] = useState([]);
  const [expirationQueueError, setExpirationQueueError] = useState(false);
  const scanInput = useRef(null);
  const scanQueue = useRef(Promise.resolve());
  const stateRequestId = useRef(0);
  const scannerRequestId = useRef(0);
  const scannerWrite = useRef(false);
  const readAuditReport = useRef(false);
  const expirationQueueRevision = useRef(0);
  const resolvedExpirationIds = useRef(new Set());
  const expirationScanVersions = useRef(new Map());
  const expirationQueueInitialized = useRef(false);
  const auditIdRef = useRef(legacyAuditId);
  const scannerEventIds = useRef(new Set());
  const scannerEventsReady = useRef(false);
  useEffect(() => {
    const syncRoute = () => {
      const nextPage = pageFromPath(window.location.pathname);
      setPage(nextPage);
      setMenuOpen(false);
      const canonicalPath = pageUrl(nextPage);
      if (window.location.pathname !== canonicalPath) window.history.replaceState({}, '', canonicalPath);
    };
    syncRoute();
    window.addEventListener('popstate', syncRoute);
    return () => window.removeEventListener('popstate', syncRoute);
  }, []);
  useEffect(() => {
    if (!menuOpen) return;
    const closeOnEscape = event => { if (event.key === 'Escape') setMenuOpen(false); };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [menuOpen]);
  function navigatePage(event, targetPage) {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    setMenuOpen(false);
    if (targetPage === page) return;
    window.history.pushState({}, '', pageUrl(targetPage));
    setPage(targetPage);
    setDialog(null);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
  useEffect(() => {
    if (manualBarcodeOpen) requestAnimationFrame(() => scanInput.current?.focus());
  }, [manualBarcodeOpen]);
  const openExpirationRequest = React.useCallback(request => {
    const product = data.products.find(item => item.barcode === request.barcode);
    const pending = request.afterAdd ? data.pendingScans.find(item => item.barcode === request.barcode) : null;
    const details = request.productDetails || pending?.productDetails;
    setDialog({
      type: 'product', product, barcode: request.barcode,
      expirationRequest: {
        ...request,
        productName: request.productName || product?.name || details?.name || null,
        expirationDate: request.expirationDate || product?.expirationDate || null,
      },
      initialLocation: expirationLocation,
      pendingCount: pending?.count, pendingDelta: pending?.delta,
      pendingStock: pending?.stockByLocation, details,
      lookUpOnOpen: !product && !details && (!pending?.lookupAfter || pending.lookupAfter <= Date.now()),
    });
  }, [data.products, data.pendingScans, expirationLocation]);
  const applyAudit = React.useCallback((snapshot, expectedAuditId) => {
    if (expectedAuditId !== auditIdRef.current) return;
    const auditId = snapshot.auditId || expectedAuditId;
    auditIdRef.current = auditId;
    setAudit(current => {
      const sameAudit = current.auditId === auditId;
      let auditScans = sameAudit ? current.auditScans : [];
      const auditMisses = snapshot.auditMisses ?? (sameAudit ? current.auditMisses : []);
      if (snapshot.auditScans) {
        const cutoff = Date.now() - auditScanLifetimeMs;
        const recent = auditScans.filter(scan => Date.parse(scan.at) > cutoff);
        const seen = new Set(recent.map(scan => scan.id));
        const added = snapshot.auditScans.filter(scan => !seen.has(scan.id));
        if (added.length || recent.length !== auditScans.length) {
          auditScans = [...added, ...recent]
            .sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id))
            .slice(0, auditFeedLimit);
        }
      }
      if (sameAudit && auditScans === current.auditScans && auditMisses === current.auditMisses) return current;
      return { auditId, auditScans, auditMisses };
    });
  }, []);
  const refresh = React.useCallback(async () => {
    const requestId = ++stateRequestId.current;
    const expectedAuditId = auditIdRef.current;
    for (let attempt = 0; requestId === stateRequestId.current; attempt++) {
      try {
        const state = await api('/api/state?recentActivity=1');
        if (requestId === stateRequestId.current) {
          setData(state);
          applyAudit(state, expectedAuditId);
          setInventoryReady(true);
          setInitialLoadError('');
        }
        return;
      } catch (error) {
        if (requestId !== stateRequestId.current) return;
        if (!canRetryRequest(error) || attempt === 2) throw error;
        await wait(750 * 2 ** attempt);
      }
    }
  }, [applyAudit]);
  const refreshScanner = React.useCallback(async () => {
    if (scannerWrite.current) return;
    const requestId = ++scannerRequestId.current;
    const expectedAuditId = auditIdRef.current;
    const { auditMisses, ...settings } = await api(readAuditReport.current ? '/api/state?scanner=1&audit=1' : '/api/state?scanner=1');
    if (requestId === scannerRequestId.current && expectedAuditId === auditIdRef.current && scanModes.includes(settings.mode)) {
      readAuditReport.current = settings.mode === 'audit';
      setScannerSettings(settings);
      applyAudit({ auditId: settings.auditId, auditMisses }, expectedAuditId);
    }
  }, [applyAudit]);
  useEffect(() => {
    refresh().catch(async error => {
      setInitialLoadError(cloudAuth ? `Could not load inventory. ${error.message}` : 'Could not connect to the inventory server. Start the app server and try again.');
      if (!cloudAuth) return;
      const admin = await api('/api/state?inventoryAdmin=1').catch(() => null);
      if (admin?.inventoryReset) setData(current => ({ ...current, inventoryReset: current.inventoryReset || admin.inventoryReset }));
    });
  }, [refresh]);
  useEffect(() => {
    if (!data.inventoryResetInProgress) return;
    const timer = window.setInterval(() => refresh().catch(() => {}), 5000);
    return () => window.clearInterval(timer);
  }, [data.inventoryResetInProgress, refresh]);
  useEffect(() => {
    // The first state request gets the inventory; these polls start after it arrives.
    if (!cloudAuth || !inventoryReady) return;
    const sync = () => {
      if (!document.hidden) refreshScanner().catch(() => {});
    };
    sync();
    const interval = window.setInterval(sync, 4000);
    window.addEventListener('focus', sync);
    document.addEventListener('visibilitychange', sync);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener('focus', sync);
      document.removeEventListener('visibilitychange', sync);
    };
  }, [inventoryReady, refreshScanner]);
  useEffect(() => {
    if (!cloudAuth || !inventoryReady) return;
    let active = true;
    let timer;
    let since;
    const pollInterval = 2500;
    let nextPoll = pollInterval;
    async function pollScannerEvents() {
      if (!document.hidden) {
        try {
          const path = since ? `/api/state?scannerEvents=1&since=${encodeURIComponent(since)}` : '/api/state?scannerEvents=1';
          const { events, nextSince } = await api(path);
          if (active && Array.isArray(events)) {
            since = nextSince || since;
            nextPoll = pollInterval;
            const seen = scannerEventIds.current;
            const latest = scannerEventsReady.current && events.find(event => !seen.has(event.id) && Number(event.delta) !== 0);
            for (const event of [...events].reverse()) seen.add(event.id);
            scannerEventIds.current = seen.size > 200 ? new Set([...seen].slice(-200)) : seen;
            scannerEventsReady.current = true;
            setError(current => current.startsWith('Could not check scanner activity.') ? '' : current);
            if (latest) {
              const quantity = Math.abs(Number(latest.delta));
              setScannerPopup({
                id: latest.id,
                action: latest.delta > 0 ? 'Added' : 'Removed',
                name: latest.productName,
                quantity,
                location: latest.location,
              });
              refresh().catch(failure => setError(`Could not refresh inventory after scanner update. ${failure.message}`));
            }
          }
        } catch (failure) {
          if (canRetryRequest(failure)) nextPoll = Math.min(nextPoll * 2, 15_000);
          else if (active) setError(`Could not check scanner activity. ${failure.message}`);
        }
      }
      if (active) timer = window.setTimeout(pollScannerEvents, nextPoll);
    }
    pollScannerEvents();
    return () => { active = false; window.clearTimeout(timer); };
  }, [inventoryReady, refresh]);
  const announce = message => {
    setToast(message);
    setToastKey(current => current + 1);
  };
  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(''), 2600); return () => clearTimeout(t); }, [toast, toastKey]);
  useEffect(() => {
    if (!scannerPopup) return;
    const timer = setTimeout(() => setScannerPopup(null), 5000);
    return () => clearTimeout(timer);
  }, [scannerPopup]);
  const stockRows = useMemo(() => data.products.flatMap(product => Object.entries(stockLocations(product)).map(
    ([location, quantity]) => ({ ...product, location, quantity }),
  )), [data.products]);
  const locationOptions = [...new Set([...scanLocations, ...stockRows.map(product => product.location)])];
  const locationTotals = scanLocations.map(location => ({
    location,
    quantity: data.products.reduce((sum, product) => sum + Number(stockLocations(product)[location] || 0), 0),
  }));
  const categoryTotals = categories.map(name => ({
    name,
    count: data.products.filter(product => (product.category || 'Other') === name).length,
  }));
  const activeCategoryTotals = categoryTotals.filter(category => category.count > 0);
  const filtered = stockRows.filter(p =>
    (category === 'All foods' || p.category === category) &&
    (!locationFilter || p.location === locationFilter) &&
    `${p.name} ${p.brand} ${p.barcode} ${p.location}`.toLowerCase().includes(query.toLowerCase()),
  ).sort((a, b) => {
    if (sortOrder === 'updated') return String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')) || a.name.localeCompare(b.name);
    if (sortOrder === 'expiration') return (a.expirationDate || '9999-12-31').localeCompare(b.expirationDate || '9999-12-31') || a.name.localeCompare(b.name);
    if (sortOrder === 'quantity') return Number(b.quantity) - Number(a.quantity) || a.name.localeCompare(b.name);
    return a.name.localeCompare(b.name) || a.location.localeCompare(b.location);
  });
  const total = data.products.reduce((sum, p) => sum + Number(p.quantity || 0), 0);
  const low = data.products.filter(p => p.quantity > 0 && p.quantity <= 2).length;
  const activeLocationCount = locationTotals.filter(location => location.quantity > 0).length;
  const datedFoods = data.products.filter(product => product.expirationDate).length;
  const expirationCoverage = data.products.length ? Math.round(datedFoods / data.products.length * 100) : 0;
  const pendingScanTotal = data.pendingScans.reduce((sum, item) => sum + Number(item.count || item.delta || 0), 0);
  const expirationStats = useMemo(() => data.products.reduce((counts, product) => {
    if (!product.expirationDate) return counts;
    const days = daysUntilExpiration(product.expirationDate);
    if (days < 0) counts.expired++;
    else if (days <= 7) counts.expiring++;
    return counts;
  }, { expired: 0, expiring: 0 }), [data.products]);
  const action = scannerSettings?.mode || 'add';
  const auditing = page === 'scan' && action === 'audit';
  const settingExpiration = page === 'scan' && action === 'expiration';
  const showExpirationQueue = settingExpiration;
  const { auditScans, auditMisses } = audit;
  useEffect(() => {
    // Audit and expiration modes need the scanner settings, which arrive with the first state.
    if (!auditing) return;
    let active = true;
    let timer;
    async function poll() {
      if (!document.hidden) {
        try {
          const expectedAuditId = auditIdRef.current;
          const feed = await api('/api/state?auditFeed=1');
          if (active && feed.auditScans) {
            // The scanner settings poll confirms a new audit before its feed can replace the current one.
            if (!cloudAuth || feed.auditId === expectedAuditId) applyAudit(feed, expectedAuditId);
            setAuditFeedError(false);
          }
        } catch {
          if (active) setAuditFeedError(true);
        }
      }
      if (active && cloudAuth) timer = window.setTimeout(poll, 1250);
    }
    poll();
    return () => { active = false; window.clearTimeout(timer); };
  }, [auditing, applyAudit]);
  useEffect(() => {
    if (!showExpirationQueue) return;
    let active = true;
    let timer;
    let nextPoll = 3000;
    async function poll() {
      if (!document.hidden) {
        const revision = expirationQueueRevision.current;
        try {
          const { expirationRequests } = await api('/api/state?expirationQueue=1');
          if (!Array.isArray(expirationRequests)) throw new Error('Expiration queue is unavailable.');
          if (active && revision === expirationQueueRevision.current) {
            const visibleRequests = expirationRequests.filter(request => !resolvedExpirationIds.current.has(request.id));
            const previousVersions = expirationScanVersions.current;
            const freshRequest = expirationQueueInitialized.current
              ? visibleRequests.filter(request => request.lastScannedAt && previousVersions.get(request.id) !== request.lastScannedAt)
                .sort((a, b) => b.lastScannedAt.localeCompare(a.lastScannedAt))[0]
              : null;
            expirationScanVersions.current = new Map(visibleRequests.map(request => [request.id, request.lastScannedAt]));
            expirationQueueInitialized.current = true;
            setExpirationRequests(visibleRequests);
            if (freshRequest && settingExpiration) openExpirationRequest(freshRequest);
            setExpirationQueueError(false);
          }
          nextPoll = 3000;
        } catch (error) {
          if (canRetryRequest(error)) nextPoll = Math.min(nextPoll * 2, 15_000);
          if (active) setExpirationQueueError(true);
        }
      }
      if (active && cloudAuth) timer = window.setTimeout(poll, nextPoll);
    }
    poll();
    return () => { active = false; window.clearTimeout(timer); };
  }, [showExpirationQueue, settingExpiration, openExpirationRequest]);
  const rememberedLocation = scannerSettings?.location;
  useEffect(() => {
    if (rememberedLocation) setExpirationLocation(rememberedLocation);
  }, [rememberedLocation]);
  const activeDestination = action === 'add' ? rememberedLocation : undefined;
  const scannerBusy = !scannerSettings || savingScanner || data.inventoryResetInProgress;
  const scanDisabled = scannerBusy || (action === 'add' && !activeDestination);
  const submitDisabled = scannerBusy || (scanDisabled && barcode.replace(/\s/g, '') !== testScanBarcode);
  const scanLabel = { add: 'Add item', remove: 'Remove item', audit: 'Check barcode', expiration: 'Find product' }[action];
  const scannerLabel = { add: activeDestination ? `Add to ${activeDestination}` : 'Choose a destination', remove: 'Remove', audit: 'Audit', expiration: 'Expiration' }[action];
  const scan = React.useCallback((code, mode, location) => {
    const clean = String(code || '').replace(/\s/g, '');
    if (!clean) return;
    const auditId = mode === 'audit' ? auditIdRef.current : undefined;
    scanQueue.current = scanQueue.current.then(async () => {
      if (auditId && auditId !== auditIdRef.current) return;
      try {
        const result = await api('/api/scans', { method: 'POST', body: JSON.stringify({ barcode: clean, action: mode, location: location || undefined, source: 'app', auditId }) });
        if (auditId && auditId !== auditIdRef.current) return;
        const prompt = result.expirationRequest || result.request;
        if (prompt && !resolvedExpirationIds.current.has(prompt.id)) {
          expirationQueueRevision.current += 1;
          setExpirationRequests(current => [...current.filter(item => item.id !== prompt.id), prompt].sort(expirationQueueOrder));
          expirationScanVersions.current.set(prompt.id, prompt.lastScannedAt);
          if (mode === 'expiration' || prompt.afterAdd) openExpirationRequest(prompt);
        }
        if (result.status === 'expiration_requested') return;
        if (result.status === 'test_scan') {
          announce(result.message);
          return;
        }
        if (result.auditScan) applyAudit({ auditScans: [result.auditScan] }, auditId);
        if (result.status === 'audit_matched') {
          announce(`${result.productName} found in inventory`);
          return;
        }
        await refresh();
        if (result.status === 'audit_unmatched') {
          announce(`${result.barcode} is missing from inventory`);
        } else if (result.status === 'needs_product') {
          if (!location && !prompt) setDialog({
            type: 'product', barcode: clean, pendingCount: result.pending.count, pendingDelta: result.pending.delta,
            pendingStock: result.pending.stockByLocation, details: result.pending.productDetails, lookUpOnOpen: !cloudAuth,
          });
          announce(location ? `Barcode queued for ${location}` : `Barcode ${clean} saved for product setup`);
        } else if (result.status === 'pending_removed') {
          announce(`Barcode ${clean} removed from pending scans`);
        } else if (result.status === 'nothing_to_remove' || result.event?.delta === 0) {
          announce(`Nothing to remove for barcode ${clean}`);
        } else {
          const storedIn = result.event?.location || location;
          const remaining = Number(result.product?.quantity);
          const quantityText = Number.isFinite(remaining) ? ` · ${remaining} in stock` : '';
          if (mode === 'remove') {
            announce(storedIn
              ? `Removed ${result.product.name} from ${storedIn}${quantityText}`
              : `Removed ${result.product.name}${quantityText}`);
          } else {
            announce(storedIn
              ? `Added ${result.product.name} to ${storedIn}${quantityText}`
              : `Added ${result.product.name}${quantityText}`);
          }
        }
      } catch (e) {
        if (!auditId || auditId === auditIdRef.current) setError(`Scan ${clean}: ${e.message}`);
      }
    });
  }, [refresh, applyAudit, openExpirationRequest]);
  function submitScan(event) {
    event.preventDefault();
    if (submitDisabled) return;
    scan(barcode, action, activeDestination);
    setBarcode('');
    if (manualBarcodeOpen) scanInput.current?.focus();
  }
  async function chooseScanMode(mode, location) {
    if (!scannerSettings || scannerWrite.current) return;
    const stopping = mode === 'stop_audit';
    if (!cloudAuth && !stopping) {
      setScannerSettings({ mode, location: location || rememberedLocation });
      if (manualBarcodeOpen) scanInput.current?.focus();
      return;
    }
    scannerRequestId.current += 1;
    scannerWrite.current = true;
    setSavingScanner(true);
    setError('');
    const expectedAuditId = auditIdRef.current;
    try {
      const saved = await api('/api/scans', {
        method: 'POST',
        body: JSON.stringify(stopping
          ? { action: 'stop_audit', auditId: expectedAuditId }
          : { action: 'set_scanner_mode', mode, location }),
      });
      if (saved.status !== (stopping ? 'audit_stopped' : 'mode_changed')) {
        throw new Error('The server did not confirm the change.');
      }
      applyAudit(saved, expectedAuditId);
      if (action === 'audit' || saved.mode === 'audit') readAuditReport.current = true;
      setScannerSettings({ mode: saved.mode, location: cloudAuth ? saved.location : rememberedLocation });
      if (stopping) announce('Audit stopped. Results cleared.');
    } catch (e) {
      setError(`${stopping ? 'Could not stop the audit.' : 'Could not set Eyoyo mode.'} ${e.message}`);
    } finally {
      scannerWrite.current = false;
      setSavingScanner(false);
      if (manualBarcodeOpen) requestAnimationFrame(() => scanInput.current?.focus());
    }
  }
  async function changeStock(product, delta) {
    try { await api('/api/stock', { method: 'POST', body: JSON.stringify({ productId: product.id, location: product.location, delta }) }); await refresh(); announce(`${delta > 0 ? 'Added' : 'Removed'} ${product.name} ${delta > 0 ? 'to' : 'from'} ${product.location}`); }
    catch (e) { setError(e.message); }
  }
  async function deleteInventory(request, showProgress) {
    await scanQueue.current;
    let batchSize = inventoryResetBatchSize;
    let successfulBatches = 0;
    let removed = 0;
    let retries = 0;
    let cleared;
    while (!cleared) {
      let result;
      try {
        result = await api('/api/scans', {
          method: 'POST', body: JSON.stringify({ ...request, action: 'delete_all_inventory', batchSize }),
        });
        retries = 0;
      } catch (error) {
        if (!cloudAuth || !canRetryRequest(error) || retries === 4) throw error;
        showProgress('Reconnecting to confirm the reset…');
        await wait(750 * 2 ** retries++);
        continue;
      }
      if (result.status === 'inventory_deleted') {
        cleared = result;
      } else if (result.status === 'deleting') {
        if (result.batchSize) {
          batchSize = result.batchSize;
          successfulBatches = 0;
        }
        if (result.deleted) {
          removed += result.deleted;
          showProgress(`Clearing ${result.phase}… ${removed} records removed.`);
          if (batchSize < inventoryResetBatchSize && ++successfulBatches >= 4) {
            batchSize += 1;
            successfulBatches = 0;
          }
        }
        if (result.retryAfterMs) await wait(result.retryAfterMs);
      } else {
        throw new Error('The server did not confirm that inventory was cleared.');
      }
    }
    stateRequestId.current += 1;
    scannerRequestId.current += 1;
    expirationQueueRevision.current += 1;
    readAuditReport.current = false;
    applyAudit({ auditId: cleared.auditId, auditMisses: [], auditScans: [] }, auditIdRef.current);
    setScannerSettings({ mode: 'add', location: cloudAuth ? cleared.location : rememberedLocation });
    setExpirationRequests([]);
    resolvedExpirationIds.current = new Set();
    expirationScanVersions.current = new Map();
    expirationQueueInitialized.current = false;
    setExpirationQueueError(false);
    setAuditFeedError(false);
    setData({ products: [], events: [], pendingScans: [], inventoryReset: { id: cloudAuth ? request.id : null, active: false } });
    setBarcode('');
    setError('');
    setScannerPopup(null);
    announce('Inventory cleared. Scanner is ready in Add mode.');
  }
  async function clearPendingScans() {
    const count = data.pendingScans.length;
    if (!count || clearingPendingScans) return;
    if (!window.confirm(`Clear all ${count} pending scan${count === 1 ? '' : 's'}? Products and inventory will stay unchanged.`)) return;
    setClearingPendingScans(true);
    setError('');
    try {
      await scanQueue.current;
      const result = await api('/api/scans', {
        method: 'POST', body: JSON.stringify({ action: 'clear_pending_scans' }),
      });
      await refresh();
      announce(`${result.deleted} pending scan${result.deleted === 1 ? '' : 's'} cleared`);
    } catch (failure) {
      setError(`Could not clear pending scans. ${failure.message}`);
    } finally {
      setClearingPendingScans(false);
    }
  }
  async function saveProduct(form) {
    await api('/api/products', { method: 'POST', body: JSON.stringify(form) });
    if (form.expirationRequestId) forgetExpirationRequest(form.expirationRequestId);
    setDialog(null);
    announce(form.productId ? `${form.name} updated` : `${form.name} saved`);
    await refresh().catch(err => setError(err.message));
  }
  function forgetExpirationRequest(id) {
    expirationQueueRevision.current += 1;
    const recent = resolvedExpirationIds.current;
    recent.add(id);
    if (recent.size > 200) recent.delete(recent.values().next().value);
    setExpirationRequests(current => current.filter(item => item.id !== id));
  }
  async function skipExpirationRequest(request) {
    await api('/api/scans', {
      method: 'POST',
      body: JSON.stringify({
        action: 'skip_expiration', barcode: request.barcode, requestId: request.id,
      }),
    });
    forgetExpirationRequest(request.id);
    setDialog(null);
    announce(`Expiration scan skipped for ${request.productName || request.barcode}`);
  }
  const cameraScan = React.useCallback(code => {
    if (!auditing) setDialog(null);
    if (!scanDisabled) scan(code, action, activeDestination);
  }, [action, activeDestination, auditing, scan, scanDisabled]);
  const latest = data.events.slice(0, 5);
  const hasFilters = query || locationFilter || category !== 'All foods';
  const pageHeading = {
    dashboard: ['Dashboard', 'Inventory totals, recent activity, and what needs using soon.'],
    scan: ['Scan', 'Scan items, update quantities, and review expiration scans.'],
    items: ['Item list', 'Search and update the foods in your inventory.'],
    profile: ['Profile', 'Manage your account and sign-in settings.'],
  }[page];
  function retryInitialLoad() {
    setInitialLoadError('');
    refresh().catch(error => setInitialLoadError(cloudAuth ? `Could not load inventory. ${error.message}` : 'Could not connect to the inventory server. Start the app server and try again.'));
  }
  const scanPageProps = {
    cloudAuth, savingScanner, scannerSettings, scannerLabel, action, scannerBusy,
    chooseScanMode, auditing, settingExpiration, scanDisabled, setDialog,
    scanLocations, activeDestination, expirationLocation, setExpirationLocation,
    manualBarcodeOpen, setManualBarcodeOpen, submitScan, scanInput, barcode,
    setBarcode, submitDisabled, scanLabel, rememberedLocation, expirationQueueError,
    expirationRequests, openExpirationRequest, shortDate, auditFeedError, auditScans,
    auditDate, auditMisses,
  };
  const dashboardPageProps = {
    data, total, activeLocationCount, scanLocations, categories, activeCategoryTotals,
    low, expirationStats, expirationCoverage, datedFoods, pendingScanTotal,
    locationTotals, latest, shortDate, onEditFood: product => setDialog({ type: 'product', product }),
  };
  const itemListPageProps = {
    data, filtered, hasFilters, query, setQuery, category, setCategory, categories,
    locationFilter, setLocationFilter, locationOptions, sortOrder, setSortOrder,
    clearingPendingScans, clearPendingScans, setDialog, stockSummary, foodEmoji,
    daysUntilExpiration, expirationDateFormat, changeStock,
  };
  return <div className="app-shell">
    {menuOpen && <button type="button" className="menu-backdrop" aria-label="Close navigation menu" onClick={() => setMenuOpen(false)}/>}
    <aside id="main-navigation" className={`sidebar ${menuOpen ? 'is-open' : ''}`}><Brand/><div className="side-label">YOUR HOME</div>
      <nav className="side-navigation" aria-label="Main navigation">{appPages.map(item => <a key={item.id} href={pageUrl(item.id)} className={`nav-item ${page === item.id ? 'active' : ''}`} aria-current={page === item.id ? 'page' : undefined} onClick={event => navigatePage(event, item.id)}>
        <span aria-hidden="true">{item.icon}</span>{item.label}{item.id === 'items' && <b>{data.products.length}</b>}
      </a>)}</nav>
      <div className="sidebar-bottom"><div className="server-status"><span className="status-dot"/><div><strong>Inventory saved</strong><small>{cloudAuth ? 'Shared household' : 'On this Mac'}</small></div></div><div className="sidebar-note">A little more organized,<br/>one scan at a time.</div></div></aside>
    <main className="main"><header className="topbar"><div className="topbar-brand"><button type="button" className="menu-toggle" aria-label={menuOpen ? 'Close navigation menu' : 'Open navigation menu'} aria-controls="main-navigation" aria-expanded={menuOpen} onClick={() => setMenuOpen(open => !open)}><span/><span/><span/></button><Brand mobile/></div><div className="topbar-right"><span className="date-label">YOUR KITCHEN INVENTORY</span>
      <button className="avatar" type="button" aria-label="Open profile" onClick={event => navigatePage(event, 'profile')}>
        {signedInEmail?.[0]?.toUpperCase() || 'A'}
      </button>
    </div></header>
      <div className="content"><div className="welcome-row"><div><div className="eyebrow">HOME INVENTORY</div><h1>{pageHeading[0]}</h1><p className="subtitle">{pageHeading[1]}</p></div>{page === 'dashboard' && <div className="welcome-art" aria-hidden="true"><span>🥬</span><span>🥫</span><span>🍋</span></div>}</div>
        {error && <div className="error-banner" role="alert">{error}<button onClick={() => setError('')}>Dismiss</button></div>}
        {page === 'profile' ? <ProfilePage email={signedInEmail} cloudAccount={cloudAuth} onSignOut={onSignOut} /> : <InventoryGate ready={inventoryReady} error={initialLoadError} onRetry={retryInitialLoad} loading={<LoadingCards/>}>
          {page === 'scan' && <ScanPage {...scanPageProps} />}
          {page === 'dashboard' && <DashboardPage {...dashboardPageProps} />}
          {page === 'items' && <ItemListPage {...itemListPageProps} />}
        </InventoryGate>}
        <footer>Made for the everyday rhythm of a home kitchen <span>✳</span></footer>
      </div>
    </main>
    {dialog?.type === 'product' && <ProductDialog key={dialog.product?.id || dialog.barcode || 'new'} existingProduct={dialog.product} initialBarcode={dialog.barcode} initialLocation={dialog.initialLocation} initialCategory={dialog.initialCategory} pendingCount={dialog.pendingCount} pendingDelta={dialog.pendingDelta} pendingStock={dialog.pendingStock} initialDetails={dialog.details} lookUpOnOpen={dialog.lookUpOnOpen} expirationRequest={dialog.expirationRequest} onClose={() => setDialog(null)} onSkipExpiration={skipExpirationRequest} onSave={saveProduct}/>}
    {dialog?.type === 'info' && <ProductInfoDialog product={dialog.product} onClose={() => setDialog(null)}/>}
    {dialog?.type === 'camera' && <CameraDialog onClose={() => setDialog(null)} onScan={cameraScan} location={activeDestination} audit={auditing} expiration={settingExpiration} error={error}/>}
    {dialog?.type === 'delete-inventory' && <DeleteInventoryDialog reset={dialog.reset} onDelete={deleteInventory}
      onClose={() => { setDialog(null); refresh().catch(err => setError(err.message)); }}
      onComplete={() => { setDialog(null); requestAnimationFrame(() => window.scrollTo(0, 0)); }}
    />}
    {scannerPopup && <div className="scanner-popup" role="status" aria-live="polite">
      <span className={`scanner-popup-icon ${scannerPopup.action === 'Added' ? 'plus' : 'minus'}`} aria-hidden="true">{scannerPopup.action === 'Added' ? '＋' : '−'}</span>
      <div><small>SCANNER · {scannerPopup.action.toUpperCase()}</small><strong>{scannerPopup.name}</strong><p>{scannerPopup.action} {scannerPopup.quantity > 1 ? `${scannerPopup.quantity} units` : '1 unit'} {scannerPopup.action === 'Added' ? 'to' : 'from'} {scannerPopup.location}</p></div>
      <button type="button" onClick={() => setScannerPopup(null)} aria-label="Dismiss scanner notification">×</button>
    </div>}
    {toast && <div className="toast" role="status" key={toastKey}><span aria-hidden="true">✓</span><span className="toast-message">{toast}</span><button type="button" onClick={() => setToast('')} aria-label="Dismiss notification">×</button></div>}
  </div>;
}

