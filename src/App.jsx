import { useCallback, useEffect, useRef, useState } from 'react';
import { api, cloudAuth } from './services/api.js';
import { appPages, auditDate, categories, daysUntilExpiration, expirationDateFormat, pageFromPath, pageUrl, shortDate } from './app/constants.js';
import { foodEmoji, stockSummary } from './app/formatters.js';
import { scanLocations, stockLocations } from './locations.js';
import { categoryBreakdown, inventoryTotals, locationBreakdown, scanControls, stockRows, visibleRows } from './app/inventory-view.js';
import { clearInventory } from './app/inventory-reset-client.js';
import { undoEntry } from './app/undo.js';
import { InventoryGate } from './inventory-gate.js';
import { useAudit } from './hooks/useAudit.js';
import { useAuditFeed } from './hooks/useAuditFeed.js';
import { useInventory } from './hooks/useInventory.js';
import { useScanAction } from './hooks/useScanAction.js';
import { useHardwareScanner } from './hooks/useHardwareScanner.js';
import { useCameraScanner } from './hooks/useCameraScanner.js';
import { useScanner } from './hooks/useScanner.js';
import { useScannerEvents } from './hooks/useScannerEvents.js';
import { Brand } from './components/Brand.jsx';
import { LoadingCards } from './components/LoadingCards.jsx';
import { ScanPage } from './pages/ScanPage.jsx';
import { DashboardPage } from './pages/DashboardPage.jsx';
import { ItemListPage } from './pages/ItemListPage.jsx';
import { WastePage } from './pages/WastePage.jsx';
import { ProfilePage } from './pages/ProfilePage.jsx';
import { ProductDialog } from './components/inventory/ProductDialog.jsx';
import { ProductInfoDialog } from './components/inventory/ProductInfoDialog.jsx';
import { DeleteInventoryDialog } from './components/inventory/DeleteInventoryDialog.jsx';
import { CameraDialog } from './components/scanning/CameraDialog.jsx';
import { WasteDialog } from './components/scanning/WasteDialog.jsx';
import { ScannerModeDialog } from './components/ScannerModeDialog.jsx';
import { wasteReasonLabel } from './waste.js';
import { applyScannerModeCommand, scanModeCommand } from './scan-commands.js';
import { applyTheme, readThemePreference, writeThemePreference } from './app/theme.js';

const pageHeadings = {
  dashboard: ['Dashboard', 'Inventory totals, recent activity, and what needs using soon.'],
  scan: ['Scan', 'Scan items, update quantities, and manage expiration dates.'],
  items: ['Item list', 'Search and update the foods in your inventory.'],
  waste: ['Waste', 'Track discarded food, see why it left, and find what you waste most.'],
  profile: ['Profile', 'Manage your account, appearance, and sign-in settings.'],
};

const pageArt = {
  dashboard: ['🥬', '🥫', '🍋'],
  scan: ['🏷️', '📷', '🛒'],
  items: ['🥕', '🧺', '🥛'],
  waste: ['🗑️', '♻️', '📉'],
  profile: ['🎨', '👤', '🔒'],
};

export function App({ signedInEmail, onSignOut }) {
  const [page, setPage] = useState(() => pageFromPath(window.location.pathname));
  const [menuOpen, setMenuOpen] = useState(false);
  const [error, setError] = useState('');
  const [failedScan, setFailedScan] = useState(null);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('All foods');
  const [sortOrder, setSortOrder] = useState('name');
  const [locationFilter, setLocationFilter] = useState('');
  const [themePreference, setThemePreference] = useState(() => readThemePreference());
  const [askExpiration, setAskExpiration] = useState(() => {
    try { return window.localStorage?.getItem('pantry-ask-expiration') === 'true'; } catch { return false; }
  });
  const [askDetails, setAskDetails] = useState(() => {
    try { return window.localStorage?.getItem('pantry-ask-details') !== 'false'; } catch { return true; }
  });
  const [clearingPendingScans, setClearingPendingScans] = useState(false);
  const [manualBarcodeOpen, setManualBarcodeOpen] = useState(false);
  const [barcode, setBarcode] = useState('');
  const [dialog, setDialog] = useState(null);
  const [toast, setToast] = useState('');
  const [toastKey, setToastKey] = useState(0);
  const [undo, setUndo] = useState(null);
  const [scannerPopup, setScannerPopup] = useState(null);
  const [wasteSummary, setWasteSummary] = useState(null);
  const [wasteLoading, setWasteLoading] = useState(false);
  const [wasteError, setWasteError] = useState('');
  const [wasteVersion, setWasteVersion] = useState(0);
  const scanInput = useRef(null);
  const swipe = useRef(null);

  const announce = useCallback((message, undoAction = null) => {
    setToast(message);
    setUndo(undoEntry(undoAction));
    setToastKey(current => current + 1);
  }, []);
  const bumpWasteVersion = useCallback(() => setWasteVersion(current => current + 1), []);

  const audit = useAudit();
  const { auditIdRef, applyAudit } = audit;
  const inventory = useInventory({ applyAudit, auditIdRef });
  const { data, refresh, inventoryReady } = inventory;
  const scanner = useScanner({
    inventoryReady: inventory.inventoryReady, applyAudit, auditIdRef,
    readAuditReport: audit.readAuditReport, manualBarcodeOpen, scanInput, setError, announce,
  });
  const action = scanner.action;
  const auditing = page === 'scan' && action === 'audit';
  const feed = useAuditFeed({ auditing, applyAudit, auditIdRef });
  useScannerEvents({ inventoryReady: inventory.inventoryReady, refresh, setError, setScannerPopup, onWasteChange: bumpWasteVersion });

  const openExpirationRequest = useCallback(request => {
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
      initialLocation: request.location || scanner.rememberedLocation || 'Cabinets',
      pendingCount: pending?.count, pendingDelta: pending?.delta,
      pendingStock: pending?.stockByLocation, details,
      lookUpOnOpen: !product && !details && (!pending?.lookupAfter || pending.lookupAfter <= Date.now()),
    });
  }, [data.products, data.pendingScans, scanner.rememberedLocation]);

  const { scan, scanQueue } = useScanAction({
    refresh, applyAudit, auditIdRef,
    openExpirationRequest, announce, setError, setDialog, onScanFailed: setFailedScan,
    onModeCommand: command => applyScannerModeCommand(command, { chooseScanMode: scanner.chooseScanMode, announce }),
  });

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
    applyTheme(themePreference);
    if (themePreference !== 'system') return;
    const media = window.matchMedia?.('(prefers-color-scheme: dark)');
    if (!media?.addEventListener) return;
    const followSystem = () => applyTheme('system');
    media.addEventListener('change', followSystem);
    return () => media.removeEventListener('change', followSystem);
  }, [themePreference]);
  useEffect(() => {
    if (!menuOpen) return;
    const closeOnEscape = event => { if (event.key === 'Escape') setMenuOpen(false); };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [menuOpen]);
  useEffect(() => {
    if (manualBarcodeOpen) requestAnimationFrame(() => scanInput.current?.focus());
  }, [manualBarcodeOpen]);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => { setToast(''); setUndo(null); }, 5200);
    return () => clearTimeout(timer);
  }, [toast, toastKey]);
  useEffect(() => {
    if (!scannerPopup) return;
    const timer = setTimeout(() => setScannerPopup(null), 5000);
    return () => clearTimeout(timer);
  }, [scannerPopup]);
  useEffect(() => {
    if (page !== 'waste' || !inventoryReady) return;
    let active = true;
    setWasteLoading(true);
    setWasteError('');
    api('/api/state?waste=1').then(answer => {
      if (!active) return;
      setWasteSummary(answer.waste || null);
      setWasteLoading(false);
    }).catch(failure => {
      if (!active) return;
      setWasteError(`Could not load waste history. ${failure.message}`);
      setWasteLoading(false);
    });
    return () => { active = false; };
  }, [page, inventoryReady, wasteVersion]);
  // A swipe from the left edge opens the menu. A swipe left on the open menu closes it.
  function beginSwipe(event) {
    const touch = event.touches[0];
    if (dialog || !touch || (!menuOpen && touch.clientX > 32)) return;
    swipe.current = { x: touch.clientX, y: touch.clientY, closes: menuOpen };
  }
  function moveSwipe(event) {
    const start = swipe.current;
    const touch = event.touches[0];
    if (!start || !touch) return;
    const sideways = start.closes ? start.x - touch.clientX : touch.clientX - start.x;
    if (sideways > 55 && sideways > Math.abs(touch.clientY - start.y) * 1.4) {
      swipe.current = null;
      setMenuOpen(!start.closes);
    }
  }
  function endSwipe() {
    swipe.current = null;
  }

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

  const rows = stockRows(data.products);
  const locationOptions = [...new Set([...scanLocations, ...rows.map(product => product.location)])];
  const locationTotals = locationBreakdown(data.products);
  const activeCategoryTotals = categoryBreakdown(data.products).filter(item => item.count > 0);
  const filtered = visibleRows(rows, { query, category, locationFilter, sortOrder });
  const totals = inventoryTotals(data.products, data.pendingScans);
  const activeLocationCount = locationTotals.filter(location => location.quantity > 0).length;
  const latest = data.events.slice(0, 5);
  const hasFilters = Boolean(query || locationFilter || category !== 'All foods');
  const rememberedLocation = scanner.rememberedLocation;
  const {
    destination: activeDestination, busy: scannerBusy, disabled: scanDisabled,
    submitDisabled, scanLabel, scannerLabel,
  } = scanControls({
    action, settings: scanner.scannerSettings, saving: scanner.savingScanner,
    resetInProgress: data.inventoryResetInProgress, rememberedLocation, barcode,
  });

  function submitScan(event) {
    event.preventDefault();
    if (submitDisabled) return;
    setFailedScan(null);
    scan(barcode, action, activeDestination, askExpiration, askDetails);
    setBarcode('');
    if (manualBarcodeOpen) scanInput.current?.focus();
  }

  function changeAskExpiration(next) {
    setAskExpiration(next);
    try { window.localStorage?.setItem('pantry-ask-expiration', next ? 'true' : 'false'); } catch { /* Keep the switch for this session. */ }
  }

  function changeAskDetails(next) {
    setAskDetails(next);
    try { window.localStorage?.setItem('pantry-ask-details', next ? 'true' : 'false'); } catch { /* Keep the switch for this session. */ }
  }

  function changeTheme(next) {
    setThemePreference(writeThemePreference(next));
  }

  async function changeStock(product, delta) {
    try {
      await api('/api/stock', { method: 'POST', body: JSON.stringify({ productId: product.id, location: product.location, delta }) });
      await refresh();
      const added = delta > 0;
      // Undo is only for a food that leaves the list. Other changes are one tap to reverse.
      const total = Object.values(stockLocations(product)).reduce((sum, amount) => sum + Number(amount || 0), 0);
      const removesFood = delta < 0 && total + delta <= 0;
      announce(
        `${added ? 'Added' : 'Removed'} ${product.name} ${added ? 'to' : 'from'} ${product.location}`,
        removesFood ? () => undoStock(product, -delta) : null,
      );
    } catch (failure) { setError(failure.message); }
  }

  // The server deletes a food at zero, so an undo adds it back when it is gone.
  async function undoStock(product, delta) {
    try {
      await api('/api/stock', { method: 'POST', body: JSON.stringify({ productId: product.id, location: product.location, delta }) })
        .catch(failure => {
          if (failure.status !== 404) throw failure;
          return api('/api/products', {
            method: 'POST',
            body: JSON.stringify({
              barcode: product.barcode, name: product.name, brand: product.brand,
              category: product.category, unit: product.unit,
              location: product.location, quantity: product.quantity,
              expirationDate: product.expirationDate,
            }),
          });
        });
      await refresh();
      announce(`${product.name} put back in ${product.location}`);
    } catch (failure) { setError(failure.message); }
  }

  async function setStock(product, value) {
    const delta = Math.max(0, Math.floor(Number(value))) - Number(product.quantity);
    if (!Number.isFinite(delta) || delta === 0) return;
    await changeStock(product, delta);
  }

  async function moveProduct(product, destination) {
    await api('/api/products', {
      method: 'POST',
      body: JSON.stringify({
        productId: product.id, barcode: product.barcode, name: product.name, brand: product.brand,
        category: product.category, unit: product.unit, location: destination, moveStockFrom: product.location,
      }),
    });
    await refresh();
    announce(`Moved ${product.name} to ${destination}`);
  }

  async function runUndo() {
    const restore = undo?.run;
    setToast('');
    setUndo(null);
    await restore?.();
  }

  async function retryAfterError() {
    setError('');
    if (failedScan) {
      const retry = failedScan;
      setFailedScan(null);
      scan(retry.barcode, retry.mode, retry.location, retry.askExpiration, retry.askDetails);
      return;
    }
    await refresh().catch(failure => setError(failure.message));
  }

  function clearFilters() {
    setQuery('');
    setCategory('All foods');
    setLocationFilter('');
  }

  async function deleteInventory(request, showProgress) {
    await scanQueue.current;
    const { cleared } = await clearInventory(request, showProgress);
    inventory.cancel();
    scanner.cancel();
    audit.readAuditReport.current = false;
    audit.applyAudit({ auditId: cleared.auditId, auditMisses: [], auditScans: [] }, audit.auditIdRef.current);
    scanner.setScannerSettings({ mode: 'add', location: cloudAuth ? cleared.location : rememberedLocation });
    feed.clearError();
    inventory.setData({ products: [], events: [], pendingScans: [], inventoryReset: { id: cloudAuth ? request.id : null, active: false } });
    inventory.clearCached();
    setBarcode('');
    setError('');
    setScannerPopup(null);
    setWasteSummary(null);
    bumpWasteVersion();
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

  async function confirmWaste({ reason, note, quantity = 1, requestId }) {
    const prompt = dialog?.type === 'waste' ? dialog.prompt : null;
    if (!prompt) return;
    const result = await api('/api/scans', {
      method: 'POST',
      body: JSON.stringify({
        action: 'confirm_waste', barcode: prompt.barcode, productId: prompt.productId,
        location: prompt.location, revision: prompt.revision, reason, note, quantity, requestId,
      }),
    });
    setDialog(null);
    bumpWasteVersion();
    await refresh().catch(failure => setError(`Could not refresh inventory. ${failure.message}`));
    const remaining = Number(result?.product?.quantity);
    const stockText = result?.product && Number.isFinite(remaining) ? ` · ${remaining} in stock` : '';
    announce(result?.status === 'duplicate'
      ? `${prompt.productName} was already recorded as wasted`
      : `Wasted ${quantity > 1 ? `${quantity} × ` : ''}${prompt.productName} from ${prompt.location}${stockText}`);
  }

  async function saveProduct(form) {
    await api('/api/products', { method: 'POST', body: JSON.stringify(form) });
    setDialog(null);
    announce(form.productId ? `${form.name} updated` : `${form.name} saved`);
    await refresh().catch(err => setError(err.message));
  }

  async function skipExpirationRequest(request) {
    await api('/api/scans', {
      method: 'POST',
      body: JSON.stringify({
        action: 'skip_expiration', barcode: request.barcode, requestId: request.id,
      }),
    });
    if (dialog?.expirationRequest?.id === request.id) setDialog(null);
    announce(`Expiration scan skipped for ${request.productName || request.barcode}`);
  }

  function closeProductDialog() {
    if (dialog?.type === 'product' && dialog.expirationRequest) {
      skipExpirationRequest(dialog.expirationRequest).catch(failure => {
        setDialog(null);
        setError(failure.message);
      });
      return;
    }
    setDialog(null);
  }

  const cameraScan = useCallback(code => {
    if (!auditing) setDialog(null);
    if (!scanDisabled || scanModeCommand(code)) scan(code, action, activeDestination, askExpiration, askDetails);
  }, [action, activeDestination, auditing, scan, scanDisabled, askExpiration, askDetails]);

  // The installed apps use the phone's native barcode scanner. Browsers open
  // the web camera dialog. Audit mode keeps the native scanner open after each scan.
  const { openCamera } = useCameraScanner({
    onScan: code => {
      setFailedScan(null);
      cameraScan(code);
    },
    continuous: auditing,
    openWebCamera: () => setDialog({ type: 'camera' }),
    setError,
  });

  // A scan from the built-in hardware engine works from any page and stays
  // on that page. It uses the current mode and destination.
  useHardwareScanner({
    onScan: code => {
      if (scanDisabled && !scanModeCommand(code)) {
        setError(action === 'add' && !activeDestination
          ? 'Choose Fridge, Freezer, or Cabinets before scanning.'
          : 'Wait for the scanner to be ready, then scan again.');
        return;
      }
      setFailedScan(null);
      cameraScan(code);
    },
  });

  const [heading, subtitle] = pageHeadings[page];
  const onEditFood = product => setDialog({ type: 'product', product });
  const scanPage = {
    scanner: {
      cloudAuth, saving: scanner.savingScanner, settings: scanner.scannerSettings, label: scannerLabel,
      action, busy: scannerBusy, chooseMode: scanner.chooseScanMode, auditing,
      disabled: scanDisabled, scanLabel, rememberedLocation,
      askExpiration, setAskExpiration: changeAskExpiration, askDetails, setAskDetails: changeAskDetails,
    },
    form: {
      open: manualBarcodeOpen, setOpen: setManualBarcodeOpen, inputRef: scanInput,
      barcode, setBarcode, submit: submitScan, submitDisabled,
    },
    locations: {
      list: scanLocations, destination: activeDestination, openDialog: openCamera,
    },
    audit: {
      auditing, feedError: feed.error, scans: audit.audit.auditScans,
      misses: audit.audit.auditMisses, dateFormat: auditDate, shortDate,
    },
  };

  return <div className="app-shell" onTouchStart={beginSwipe} onTouchMove={moveSwipe} onTouchEnd={endSwipe} onTouchCancel={endSwipe}>
    <button type="button" className={`menu-backdrop ${menuOpen ? 'is-open' : ''}`} aria-label="Close navigation menu" tabIndex={-1} onClick={() => setMenuOpen(false)}/>
    <aside id="main-navigation" className={`sidebar ${menuOpen ? 'is-open' : ''}`}><Brand/><div className="side-label">YOUR HOME</div>
      <nav className="side-navigation" aria-label="Main navigation">{appPages.map(item => <a key={item.id} href={pageUrl(item.id)} className={`nav-item ${page === item.id ? 'active' : ''}`} aria-current={page === item.id ? 'page' : undefined} onClick={event => navigatePage(event, item.id)}>
        <span aria-hidden="true">{item.icon}</span>{item.label}{item.id === 'items' && <b>{data.products.length}</b>}
      </a>)}</nav>
      <div className="sidebar-bottom"><div className="server-status"><span className="status-dot"/><div><strong>Inventory saved</strong><small>{cloudAuth ? 'Shared household' : 'On this Mac'}</small></div></div><div className="sidebar-note">A little more organized,<br/>one scan at a time.</div></div></aside>
    <main className="main"><header className="topbar"><div className="topbar-brand"><button type="button" className={`menu-toggle ${menuOpen ? 'is-open' : ''}`} aria-label={menuOpen ? 'Close navigation menu' : 'Open navigation menu'} aria-controls="main-navigation" aria-expanded={menuOpen} onClick={() => setMenuOpen(open => !open)}><span/><span/><span/></button><Brand mobile/></div><div className="topbar-right"><button type="button" className="scan-pill" aria-haspopup="dialog" aria-label={`Scanner mode: ${scannerLabel}. Change scanner mode.`} onClick={() => setDialog({ type: 'scanner-mode' })}>{scannerLabel}<span aria-hidden="true">▾</span></button><span className="date-label">YOUR KITCHEN INVENTORY</span>
      <button className="avatar" type="button" aria-label="Open profile" onClick={event => navigatePage(event, 'profile')}>
        {signedInEmail?.[0]?.toUpperCase() || 'A'}
      </button>
    </div></header>
              <div className="content"><div className="welcome-row"><div><div className="eyebrow">HOME INVENTORY</div><h1>{heading}</h1><p className="subtitle">{subtitle}</p></div><div className="welcome-art" aria-hidden="true">{pageArt[page].map(icon => <span key={icon}>{icon}</span>)}</div></div>
        {error && <div className="error-banner" role="alert"><span>{error}</span><span className="error-actions"><button type="button" onClick={retryAfterError}>{failedScan ? 'Try scan again' : 'Try again'}</button><button type="button" onClick={() => setError('')}>Dismiss</button></span></div>}
        {!error && inventory.staleAt && <p className="data-note" role="status">Showing saved data from {shortDate(inventory.staleAt)}. The app updates when the connection returns.</p>}
        {page === 'profile' ? <ProfilePage email={signedInEmail} cloudAccount={cloudAuth} onSignOut={onSignOut} themePreference={themePreference} onThemeChange={changeTheme} /> : <InventoryGate ready={inventory.inventoryReady} error={inventory.initialLoadError} onRetry={inventory.retryInitialLoad} loading={<LoadingCards/>}>
          {page === 'scan' && <ScanPage {...scanPage} />}
          {page === 'dashboard' && <DashboardPage
            data={data}
            stats={{ ...totals, activeLocationCount, locationTotals, activeCategoryTotals }}
            view={{ scanLocations, categories, latest, shortDate, onEditFood }}
          />}
          {page === 'items' && <ItemListPage
            data={data}
            list={{ rows: filtered, hasFilters }}
            filters={{ query, setQuery, category, setCategory, categories, locationFilter, setLocationFilter, locationOptions, sortOrder, setSortOrder, clear: clearFilters }}
            actions={{ clearingPendingScans, clearPendingScans, openDialog: setDialog, changeStock, setStock, moveProduct }}
            format={{ stockSummary, foodEmoji, daysUntilExpiration, expirationDateFormat }}
          />}
          {page === 'waste' && <WastePage
            summary={wasteSummary} loading={wasteLoading} error={wasteError}
            onRetry={bumpWasteVersion}
          />}
        </InventoryGate>}
        <footer>Made for the everyday rhythm of a home kitchen <span>✳</span></footer>
      </div>
    </main>
    {dialog?.type === 'product' && <ProductDialog key={dialog.product?.id || dialog.barcode || 'new'} existingProduct={dialog.product} initialBarcode={dialog.barcode} initialLocation={dialog.initialLocation} initialCategory={dialog.initialCategory} pendingCount={dialog.pendingCount} pendingDelta={dialog.pendingDelta} pendingStock={dialog.pendingStock} initialDetails={dialog.details} lookUpOnOpen={dialog.lookUpOnOpen} expirationRequest={dialog.expirationRequest} onClose={closeProductDialog} onSkipExpiration={skipExpirationRequest} onSave={saveProduct}/>}
    {dialog?.type === 'info' && <ProductInfoDialog product={dialog.product} onClose={() => setDialog(null)}/>}
    {dialog?.type === 'camera' && <CameraDialog onClose={() => setDialog(null)} onScan={cameraScan} location={activeDestination} audit={auditing} error={error}/>}
    {dialog?.type === 'scanner-mode' && <ScannerModeDialog action={action} destination={activeDestination} locations={scanLocations} busy={scannerBusy} onChoose={(mode, location) => scanner.chooseScanMode(mode, location)} onClose={() => setDialog(null)} askExpiration={askExpiration} setAskExpiration={changeAskExpiration} askDetails={askDetails} setAskDetails={changeAskDetails}/>}
    {dialog?.type === 'waste' && <WasteDialog prompt={dialog.prompt} onClose={() => setDialog(null)} onConfirm={confirmWaste}/>}
    {dialog?.type === 'delete-inventory' && <DeleteInventoryDialog reset={dialog.reset} onDelete={deleteInventory}
      onClose={() => { setDialog(null); refresh().catch(err => setError(err.message)); }}
      onComplete={() => { setDialog(null); requestAnimationFrame(() => window.scrollTo(0, 0)); }}
    />}
    {scannerPopup && <div className="scanner-popup" role="status" aria-live="polite">
      <span className={`scanner-popup-icon ${scannerPopup.action === 'Added' ? 'plus' : 'minus'}`} aria-hidden="true">{scannerPopup.action === 'Added' ? '＋' : '−'}</span>
      <div><small>SCANNER · {scannerPopup.action.toUpperCase()}</small><strong>{scannerPopup.name}</strong><p>{scannerPopup.action} {scannerPopup.quantity > 1 ? `${scannerPopup.quantity} units` : '1 unit'} {scannerPopup.action === 'Added' ? 'to' : 'from'} {scannerPopup.location}{scannerPopup.reason ? ` · ${wasteReasonLabel(scannerPopup.reason)}` : ''}</p></div>
      <button type="button" onClick={() => setScannerPopup(null)} aria-label="Dismiss scanner notification">×</button>
    </div>}
    {toast && <div className="toast" role="status" key={toastKey}><span aria-hidden="true">✓</span><span className="toast-message">{toast}</span>{undo && <button type="button" className="toast-undo" onClick={runUndo}>Undo</button>}<button type="button" onClick={() => setToast('')} aria-label="Dismiss notification">×</button></div>}
  </div>;
}
