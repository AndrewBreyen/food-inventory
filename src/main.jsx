import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Amplify } from 'aws-amplify';
import { confirmResetPassword, confirmSignIn, fetchAuthSession, getCurrentUser, resetPassword, signIn, signInWithRedirect, signOut } from 'aws-amplify/auth';
import { cognitoUserPoolsTokenProvider } from 'aws-amplify/auth/cognito';
import { Hub, sessionStorage } from 'aws-amplify/utils';
import './styles.css';

let cloudAuth = false;
let apiBaseUrl = '';

const categories = ['Pantry', 'Produce', 'Dairy', 'Frozen', 'Beverages', 'Snacks', 'Other'];
const api = async (path, options = {}) => {
  const session = cloudAuth ? await fetchAuthSession() : null;
  const token = session?.tokens?.idToken?.toString();
  const response = await fetch(`${apiBaseUrl}${path}`, { ...options, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...(options.headers || {}) } });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Something went wrong.');
  return data;
};
const shortDate = value => new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(value));

const productLookupPath = barcode => `/api/products/lookup/${encodeURIComponent(barcode)}`;

function ProductDialog({ onClose, onSave, initialBarcode = '', pendingCount = 0, pendingDelta, initialDetails, lookUpOnOpen }) {
  const startingQuantity = pendingDelta === undefined ? Math.max(1, pendingCount) : Math.max(0, pendingDelta);
  const [form, setForm] = useState({
    barcode: initialBarcode,
    name: initialDetails?.name || '',
    brand: initialDetails?.brand || '',
    category: initialDetails?.category || 'Pantry',
    location: 'Pantry',
    quantity: startingQuantity,
    unit: 'item',
  });
  const [source, setSource] = useState(initialDetails);
  const [lookup, setLookup] = useState('');
  const set = (key, value) => setForm(old => ({ ...old, [key]: value }));
  useEffect(() => {
    if (!lookUpOnOpen || !initialBarcode || initialDetails) return;
    const controller = new AbortController();
    api(productLookupPath(initialBarcode), { signal: controller.signal }).then(({ details }) => {
      if (!details || controller.signal.aborted) return;
      setForm(old => old.barcode === initialBarcode ? {
        ...old,
        name: old.name || details.name,
        brand: old.brand || details.brand,
        category: old.category === 'Pantry' && details.category ? details.category : old.category,
      } : old);
      setSource(details);
    }).catch(() => {});
    return () => controller.abort();
  }, [initialBarcode, initialDetails, lookUpOnOpen]);

  async function findProduct() {
    const barcode = form.barcode.trim();
    if (!barcode) return setLookup('Enter a barcode first.');
    setLookup('Looking up product…');
    try {
      const { details } = await api(productLookupPath(barcode));
      if (!details) return setLookup('No match found. Add the details manually.');
      setForm(old => old.barcode.trim() === barcode ? {
        ...old, name: details.name, brand: details.brand || old.brand, category: details.category || old.category,
      } : old);
      setSource(details);
      setLookup('');
    } catch { setLookup('Lookup unavailable. You can still enter the details manually.'); }
  }
  return <div className="scrim" onMouseDown={e => e.target === e.currentTarget && onClose()}>
    <form className="dialog" onSubmit={e => {
      e.preventDefault();
      onSave(form.barcode === initialBarcode && pendingCount > 0 ? { ...form, pendingDelta: pendingDelta ?? pendingCount } : form);
    }}>
      <div className="dialog-top"><div><span className="eyebrow">YOUR PANTRY</span><h2>Add a food</h2></div><button type="button" className="close-btn" onClick={onClose} aria-label="Close">×</button></div>
      <p className="muted">Save it once, then every scan can update its quantity.</p>
      <label>Barcode <div className="lookup-row"><input value={form.barcode} onChange={e => set('barcode', e.target.value)} placeholder="Scan or enter a barcode" /><button className="button button-light" type="button" onClick={findProduct}>Look up</button></div></label>
      {lookup && <div className="lookup-note">{lookup}</div>}
      {source && source.code.replace(/^0+/, '') === form.barcode.trim().replace(/^0+/, '') &&
        <div className="lookup-note">Details from <a href={`https://world.openfoodfacts.org/product/${source.code}`} target="_blank" rel="noreferrer">Open Food Facts</a>. Review before saving.</div>}
      <label>Food name<input required autoFocus value={form.name} onChange={e => set('name', e.target.value)} placeholder="e.g. Rolled oats" /></label>
      <div className="form-grid"><label>Brand<input value={form.brand} onChange={e => set('brand', e.target.value)} placeholder="Optional" /></label><label>Category<select value={form.category} onChange={e => set('category', e.target.value)}>{categories.map(c => <option key={c}>{c}</option>)}</select></label></div>
      <div className="form-grid"><label>Starting amount<input type="number" min="0" step="1" value={form.quantity} onChange={e => set('quantity', e.target.value)} /></label><label>Unit<input value={form.unit} onChange={e => set('unit', e.target.value)} placeholder="item, bag, jar…" /></label></div>
      <label>Stored in<input value={form.location} onChange={e => set('location', e.target.value)} /></label>
      <div className="dialog-actions"><button type="button" className="button button-light" onClick={onClose}>Cancel</button><button className="button button-primary" type="submit">Save food</button></div>
    </form>
  </div>;
}

function SignInGate({ children }) {
  const [user, setUser] = useState(undefined);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [resetCode, setResetCode] = useState('');
  const [step, setStep] = useState('sign-in');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    fetch('/runtime-config.json').then(response => response.ok ? response.json() : null).catch(() => null).then(config => {
      if (config?.userPoolId && config?.userPoolClientId) {
        cloudAuth = true;
        Amplify.configure({ Auth: { Cognito: { userPoolId: config.userPoolId, userPoolClientId: config.userPoolClientId, loginWith: { email: true } } } });
        cognitoUserPoolsTokenProvider.setKeyValueStorage(sessionStorage);
        return getCurrentUser().then(setUser).catch(() => setUser(null));
      }
      setUser(null);
    }).catch(() => setUser(null));
  }, []);
  if (user === undefined) return <div className="auth-loading">Opening your pantry…</div>;
  if (!cloudAuth) return children;

  function changeStep(nextStep) {
    setStep(nextStep);
    setPassword('');
    setNewPassword('');
    setResetCode('');
    setError('');
    setNotice('');
  }

  async function sendResetCode(event) {
    if (!event.currentTarget.form.elements.namedItem('email').reportValidity()) return;
    setError('');
    setNotice('');
    setBusy(true);
    try {
      await resetPassword({ username: email.trim() });
      setNotice('If this email can receive a reset code, it will arrive shortly. Use the newest code.');
    } catch (failure) {
      setError(failure.message || 'Could not request a reset code.');
    } finally {
      setBusy(false);
    }
  }

  async function submit(event) {
    event.preventDefault();
    setError('');
    setNotice('');
    setBusy(true);
    const username = email.trim();
    try {
      if (step === 'reset') {
        await confirmResetPassword({ username, confirmationCode: resetCode.trim(), newPassword });
        changeStep('sign-in');
        setNotice('Password updated. Sign in with your new password.');
      } else if (step === 'first-password') {
        await confirmSignIn({ challengeResponse: newPassword });
        setUser(await getCurrentUser());
        changeStep('sign-in');
      } else {
        const result = await signIn({ username, password });
        if (result.isSignedIn) setUser(await getCurrentUser());
        else if (result.nextStep.signInStep === 'CONFIRM_SIGN_IN_WITH_NEW_PASSWORD_REQUIRED') changeStep('first-password');
        else if (result.nextStep.signInStep === 'RESET_PASSWORD') changeStep('reset');
        else setError('This sign-in step is not supported yet. Contact the person who set up the pantry.');
      }
    } catch (failure) {
      if (failure.name === 'PasswordResetRequiredException') changeStep('reset');
      else setError(failure.message || 'Could not complete this request.');
    } finally {
      setBusy(false);
    }
  }
  if (user) return <>{React.cloneElement(children, { signedInEmail: user.signInDetails?.loginId || user.username, onSignOut: async () => { await signOut(); setUser(null); } })}</>;
  const signingIn = step === 'sign-in';
  const resetting = step === 'reset';
  return <main className="auth-screen">
    <form className="auth-card" onSubmit={submit}>
      <div className="brand"><div className="brand-mark">P</div><span>pantry<span className="brand-dot">.</span></span></div>
      <h1>{signingIn ? 'Welcome back' : resetting ? 'Reset password' : 'Choose a new password'}</h1>
      {signingIn && <p>Sign in to see your household inventory.</p>}
      {resetting && <p>Enter the code from your email to choose a new password.</p>}
      {(signingIn || resetting) && <label>Email
        <input name="email" type="email" required autoComplete="username" value={email} onChange={event => setEmail(event.target.value)} />
      </label>}
      {signingIn && <label>Password
        <input type="password" required autoComplete="current-password" value={password} onChange={event => setPassword(event.target.value)} />
      </label>}
      {resetting && <label>Email code
        <input required inputMode="numeric" autoComplete="one-time-code" value={resetCode} onChange={event => setResetCode(event.target.value)} />
      </label>}
      {!signingIn && <label>New password
        <input type="password" required minLength={12} autoComplete="new-password" value={newPassword} onChange={event => setNewPassword(event.target.value)} />
        <small>Use at least 12 characters, including uppercase and lowercase letters, a number, and a symbol.</small>
      </label>}
      {error && <div className="error-banner" role="alert">{error}</div>}
      {notice && <p role="status">{notice}</p>}
      <button className="button button-primary" type="submit" disabled={busy}>{signingIn ? 'Sign in' : 'Save new password'}</button>
      {signingIn && <button className="button button-light" type="button" disabled={busy} onClick={() => changeStep('reset')}>Forgot password?</button>}
      {resetting && <button className="button button-light" type="button" disabled={busy} onClick={sendResetCode}>Send a code</button>}
      {!signingIn && <button className="signout-button" type="button" disabled={busy} onClick={() => changeStep('sign-in')}>Back to sign in</button>}
    </form>
  </main>;
}

function PagesSignInGate({ children }) {
  const [session, setSession] = useState(undefined);
  const [configured, setConfigured] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    function fail(message) {
      if (controller.signal.aborted) return;
      setError(message);
      setSession(null);
    }
    async function readSession() {
      try {
        const auth = await fetchAuthSession();
        if (!controller.signal.aborted) setSession(auth.tokens?.idToken ?? null);
      } catch {
        fail('Could not load your sign-in session. Try signing in again.');
      }
    }
    const stopListening = Hub.listen('auth', ({ payload }) => {
      if (payload.event === 'signInWithRedirect') void readSession();
      if (payload.event === 'signInWithRedirect_failure') fail('AWS sign-in did not finish. Try again.');
    });
    async function initialize() {
      try {
        const response = await fetch(`${import.meta.env.BASE_URL}runtime-config.json`, { signal: controller.signal });
        if (!response.ok) throw new Error('Missing runtime configuration');
        const config = await response.json();
        if (controller.signal.aborted) return;
        const apiUrl = new URL(config.apiBaseUrl);
        const siteUrl = new URL(config.siteUrl);
        if (apiUrl.protocol !== 'https:' || siteUrl.href !== new URL(import.meta.env.BASE_URL, window.location.origin).href ||
            !config.authDomain?.endsWith('.amazoncognito.com') || !config.userPoolId || !config.userPoolClientId) {
          throw new Error('Invalid runtime configuration');
        }
        apiBaseUrl = apiUrl.origin;
        cloudAuth = true;
        cognitoUserPoolsTokenProvider.setKeyValueStorage(sessionStorage);
        Amplify.configure({ Auth: { Cognito: {
          userPoolId: config.userPoolId,
          userPoolClientId: config.userPoolClientId,
          loginWith: { oauth: {
            domain: config.authDomain,
            scopes: ['openid', 'email'],
            redirectSignIn: [siteUrl.href],
            redirectSignOut: [siteUrl.href],
            responseType: 'code',
          } },
        } } });
        setConfigured(true);
        await readSession();
      } catch {
        fail('Food Inventory sign-in could not be loaded. Refresh to try again.');
      }
    }
    void initialize();
    return () => {
      controller.abort();
      stopListening();
    };
  }, []);

  async function openSignIn() {
    setError('');
    setBusy(true);
    try {
      await signInWithRedirect();
    } catch {
      setError('Could not open AWS sign-in. Try again.');
      setBusy(false);
    }
  }

  if (session === undefined) return <div className="auth-loading">Opening your pantry…</div>;
  if (session) return React.cloneElement(children, {
    signedInEmail: session.payload.email || 'Household account',
    onSignOut: async () => { await signOut(); setSession(null); },
  });
  return <main className="auth-screen">
    <section className="auth-card">
      <div className="brand"><div className="brand-mark">P</div><span>pantry<span className="brand-dot">.</span></span></div>
      <h1>Welcome back</h1>
      <p>Sign in to see your household inventory.</p>
      {error && <div className="error-banner" role="alert">{error}</div>}
      {configured && <button className="button button-primary" type="button" onClick={openSignIn} disabled={busy}>Sign in with AWS</button>}
    </section>
  </main>;
}

function CameraDialog({ onClose, onScan }) {
  const video = useRef(null);
  const [message, setMessage] = useState('Starting camera…');
  useEffect(() => {
    let stream;
    let active = true;
    let timer;
    (async () => {
      if (!('BarcodeDetector' in window)) return setMessage('Barcode detection is not supported in this browser. Use the scan field or manual entry instead.');
      try {
        const detector = new window.BarcodeDetector({ formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'qr_code'] });
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
        if (!active) return stream.getTracks().forEach(track => track.stop());
        video.current.srcObject = stream;
        await video.current.play();
        setMessage('Point the camera at a barcode');
        timer = window.setInterval(async () => {
          if (!active || !video.current || video.current.readyState < 2) return;
          try {
            const codes = await detector.detect(video.current);
            if (codes.length && codes[0].rawValue) { active = false; onScan(codes[0].rawValue); }
          } catch { /* Keep scanning while the camera focuses. */ }
        }, 280);
      } catch { setMessage('Camera access was unavailable. Check browser permission or use the scan field.'); }
    })();
    return () => { active = false; window.clearInterval(timer); stream?.getTracks().forEach(track => track.stop()); };
  }, [onScan]);
  return <div className="scrim" onMouseDown={e => e.target === e.currentTarget && onClose()}><section className="dialog camera-dialog"><div className="dialog-top"><div><span className="eyebrow">CAMERA SCAN</span><h2>Scan a barcode</h2></div><button className="close-btn" onClick={onClose}>×</button></div><video ref={video} muted playsInline/><div className="scan-frame"/><p className="camera-message">{message}</p></section></div>;
}

function App({ signedInEmail, onSignOut }) {
  const [data, setData] = useState({ products: [], events: [], pendingScans: [] });
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('All foods');
  const [action, setAction] = useState('add');
  const [barcode, setBarcode] = useState('');
  const [dialog, setDialog] = useState(null);
  const [toast, setToast] = useState('');
  const scanInput = useRef(null);
  const refresh = async () => setData(await api('/api/state'));
  useEffect(() => { refresh().catch(() => setError('Could not connect to the inventory server. Start the app server and try again.')); }, []);
  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(''), 2600); return () => clearTimeout(t); }, [toast]);
  const filtered = useMemo(() => data.products.filter(p => (category === 'All foods' || p.category === category) && `${p.name} ${p.brand} ${p.barcode} ${p.location}`.toLowerCase().includes(query.toLowerCase())), [data.products, category, query]);
  const total = data.products.reduce((sum, p) => sum + Number(p.quantity || 0), 0);
  const low = data.products.filter(p => p.quantity > 0 && p.quantity <= 2).length;
  async function scan(code, mode = action) {
    const clean = String(code || '').replace(/\s/g, '');
    if (!clean) return;
    setError('');
    try {
      const result = await api('/api/scans', { method: 'POST', body: JSON.stringify({ barcode: clean, action: mode, source: 'app' }) });
      await refresh();
      if (result.status === 'needs_product') {
        setDialog({
          type: 'product', barcode: clean, pendingCount: result.pending.count, pendingDelta: result.pending.delta,
          details: result.pending.productDetails, lookUpOnOpen: !cloudAuth,
        });
        setToast('New barcode saved for product setup');
      } else if (result.status === 'pending_removed') {
        setToast('One pending scan removed');
      } else if (result.status === 'nothing_to_remove') {
        setToast('Nothing to remove for this barcode');
      } else setToast(mode === 'remove' ? `${result.product.name} removed` : `${result.product.name} added`);
    } catch (e) { setError(e.message); }
    setBarcode('');
  }
  async function changeStock(product, delta) {
    try { await api('/api/stock', { method: 'POST', body: JSON.stringify({ productId: product.id, delta }) }); await refresh(); setToast(delta > 0 ? `${product.name} added` : `${product.name} removed`); }
    catch (e) { setError(e.message); }
  }
  async function saveProduct(form) {
    try { await api('/api/products', { method: 'POST', body: JSON.stringify(form) }); await refresh(); setDialog(null); setToast(`${form.name} saved`); }
    catch (e) { setError(e.message); }
  }
  const cameraScan = React.useCallback(code => { setDialog(null); scan(code); }, [action, data.pendingScans]);
  const latest = data.events.slice(0, 5);
  return <div className="app-shell">
    <aside className="sidebar"><div className="brand"><div className="brand-mark">P</div><span>pantry<span className="brand-dot">.</span></span></div><div className="side-label">YOUR HOME</div><button className="nav-item active"><span>▦</span> Inventory <b>{data.products.length}</b></button><button className="nav-item" onClick={() => document.getElementById('recent')?.scrollIntoView({ behavior: 'smooth' })}><span>◷</span> Recent activity</button><div className="sidebar-bottom"><div className="server-status"><span className="status-dot"/><div><strong>Inventory saved</strong><small>{cloudAuth ? 'Shared household' : 'On this Mac'}</small></div></div>{signedInEmail && <button className="signout-button" onClick={onSignOut}>Sign out · {signedInEmail}</button>}<div className="sidebar-note">A little more organized,<br/>one scan at a time.</div></div></aside>
    <main className="main"><header className="topbar"><div className="mobile-brand"><span className="brand-mark">P</span> pantry<span className="brand-dot">.</span></div><div className="topbar-right"><span className="date-label">YOUR KITCHEN INVENTORY</span><button className="avatar">A</button></div></header>
      <div className="content"><div className="welcome-row"><div><div className="eyebrow">HOME INVENTORY</div><h1>Your pantry, <em>at a glance.</em></h1><p className="subtitle">Keep track of what you have and what’s running low.</p></div><div className="welcome-art" aria-hidden="true"><span>🥬</span><span>🥫</span><span>🍋</span></div></div>
        <section className="scan-panel"><div className="scan-copy"><div className="scan-icon">⌕</div><div><h2>Quick scan</h2><p>{data.scannerMode ? `Eyoyo is in ${data.scannerMode === 'remove' ? 'Remove' : 'Add'} mode.` : 'Scan a barcode or enter it below to update stock.'}</p></div></div><div className="scan-actions"><div className="segmented"><button className={action === 'add' ? 'selected' : ''} onClick={() => setAction('add')}>＋ Add</button><button className={action === 'remove' ? 'selected remove-selected' : ''} onClick={() => setAction('remove')}>− Remove</button></div><button className="button button-camera" onClick={() => setDialog({ type: 'camera' })}><span>▣</span> Camera</button></div><form className="scan-form" onSubmit={e => { e.preventDefault(); scan(barcode); }}><span className="input-scan-icon">⌕</span><input ref={scanInput} value={barcode} onChange={e => setBarcode(e.target.value)} placeholder="Scan barcode or type it here…" aria-label="Barcode"/><button type="submit" className="button button-dark">{action === 'add' ? 'Add item' : 'Remove item'} <span>↗</span></button></form><div className="scan-hint"><span className="kbd">↵</span> A connected USB or Bluetooth scanner types here and presses Enter.</div></section>
        {error && <div className="error-banner">{error}<button onClick={() => setError('')}>Dismiss</button></div>}
        <div className="stats-grid"><div className="stat-card"><div className="stat-top"><span>ITEMS IN STOCK</span><span className="stat-icon green">▤</span></div><strong>{total}</strong><small>across {data.products.length} foods</small></div><div className="stat-card"><div className="stat-top"><span>FOODS TRACKED</span><span className="stat-icon yellow">◉</span></div><strong>{data.products.length}</strong><small>unique products</small></div><div className="stat-card"><div className="stat-top"><span>RUNNING LOW</span><span className="stat-icon peach">⌄</span></div><strong>{low}</strong><small>{low ? '2 or fewer in stock' : 'you’re all stocked up'}</small></div><div className="stat-card tip-card"><div className="tip-star">✳</div><div><strong>Small steps add up.</strong><p>Scan groceries as they come in, and your pantry stays in sync.</p></div></div></div>
        <section className="inventory-section"><div className="section-head"><div><div className="eyebrow">THE SHELVES</div><h2>Your foods <span className="count-pill">{filtered.length}</span></h2></div><button className="button button-primary" onClick={() => setDialog({ type: 'product', barcode: '' })}><span>＋</span> Add food</button></div><div className="toolbar"><div className="search-wrap"><span>⌕</span><input value={query} onChange={e => setQuery(e.target.value)} placeholder="Search your pantry"/></div><div className="filter-wrap"><span>Category</span><select value={category} onChange={e => setCategory(e.target.value)}><option>All foods</option>{categories.map(c => <option key={c}>{c}</option>)}</select></div></div>
          {data.pendingScans.length > 0 && <div className="pending-box">
            <div><strong>{data.pendingScans.length} pending scan{data.pendingScans.length > 1 ? 's' : ''}</strong><p>Add details for barcodes that haven’t been matched automatically.</p></div>
            <div className="pending-list">{data.pendingScans.map(item => <button key={item.id} onClick={() => setDialog({
              type: 'product', barcode: item.barcode, pendingCount: item.count, pendingDelta: item.delta,
              details: item.productDetails, lookUpOnOpen: !item.lookupAfter || item.lookupAfter <= Date.now(),
            })}>
              {item.productDetails ? <strong>{item.productDetails.name}</strong> : <code>{item.barcode}</code>}
              <span>{item.count} scan{item.count === 1 ? '' : 's'} · {item.productDetails ? 'Review match' : 'Add details'} →</span>
            </button>)}</div>
          </div>}
          {filtered.length === 0 ? <div className="empty-state"><div className="empty-illustration">🥣</div><h3>{query || category !== 'All foods' ? 'No foods found' : 'Your pantry is ready'}</h3><p>{query || category !== 'All foods' ? 'Try another search or category.' : 'Add your first food, or scan a barcode to get started.'}</p>{!data.products.length && <button className="button button-primary" onClick={() => setDialog({ type: 'product', barcode: '' })}>＋ Add your first food</button>}</div> : <div className="product-list"><div className="list-heading"><span>FOOD</span><span>LOCATION</span><span>IN STOCK</span><span>UPDATE</span></div>{filtered.map((product, i) => <article className="product-row" key={product.id}><div className="food-cell"><div className={`food-emoji tone-${i % 5}`}>{foodEmoji(product.category)}</div><div><strong>{product.name}</strong><small>{[product.brand, product.category, product.barcode].filter(Boolean).join(' · ')}{product.catalogCode && <> · <a href={`https://world.openfoodfacts.org/product/${product.catalogCode}`} target="_blank" rel="noreferrer">Open Food Facts</a></>}</small></div></div><div className="location-cell"><span className="pin">⌖</span>{product.location}</div><div className="quantity-cell"><strong>{product.quantity}</strong><small>{product.unit}{product.quantity === 1 ? '' : 's'}</small>{product.quantity > 0 && product.quantity <= 2 && <span className="low-badge">LOW</span>}</div><div className="row-actions"><button aria-label={`Remove one ${product.name}`} onClick={() => changeStock(product, -1)}>−</button><button aria-label={`Add one ${product.name}`} onClick={() => changeStock(product, 1)}>＋</button></div></article>)}</div>}
        </section>
        <section className="recent-section" id="recent"><div className="section-head compact-head"><div><div className="eyebrow">JUST HAPPENED</div><h2>Recent activity</h2></div><span className="muted">Latest 5 updates</span></div>{latest.length ? <div className="activity-list">{latest.map(event => <div className="activity-row" key={event.id}><span className={`activity-symbol ${event.delta >= 0 ? 'plus' : 'minus'}`}>{event.delta >= 0 ? '＋' : '−'}</span><div><strong>{event.productName}</strong><small>{event.source === 'scanner' ? 'Scanner' : event.source === 'setup' ? 'Initial stock' : 'Inventory update'} · {shortDate(event.at)}</small></div><b className={event.delta >= 0 ? 'delta-positive' : 'delta-negative'}>{event.delta > 0 ? '+' : ''}{event.delta}</b></div>)}</div> : <div className="activity-empty">Stock changes will show up here.</div>}</section>
        <footer>Made for the everyday rhythm of a home kitchen <span>✳</span></footer>
      </div>
    </main>
    {dialog?.type === 'product' && <ProductDialog initialBarcode={dialog.barcode} pendingCount={dialog.pendingCount} pendingDelta={dialog.pendingDelta} initialDetails={dialog.details} lookUpOnOpen={dialog.lookUpOnOpen} onClose={() => setDialog(null)} onSave={saveProduct}/>}
    {dialog?.type === 'camera' && <CameraDialog onClose={() => setDialog(null)} onScan={cameraScan}/>}
    {toast && <div className="toast"><span>✓</span>{toast}</div>}
  </div>;
}

function foodEmoji(category) { return ({ Pantry: '🌾', Produce: '🥬', Dairy: '🥛', Frozen: '🧊', Beverages: '🧃', Snacks: '🥨', Other: '🥣' })[category] || '🥣'; }

const InventorySignIn = import.meta.env.MODE === 'github-pages' ? PagesSignInGate : SignInGate;
createRoot(document.getElementById('root')).render(<React.StrictMode><InventorySignIn><App/></InventorySignIn></React.StrictMode>);
