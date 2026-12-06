import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Amplify } from 'aws-amplify';
import { confirmResetPassword, confirmSignIn, fetchAuthSession, getCurrentUser, resetPassword, signIn, signInWithRedirect, signOut } from 'aws-amplify/auth';
import { cognitoUserPoolsTokenProvider } from 'aws-amplify/auth/cognito';
import { Hub, defaultStorage, sessionStorage } from 'aws-amplify/utils';
import './styles.css';
import { scanLocation, scanLocations, stockLocations, totalStock } from './locations.js';
import { auditFeedLimit, auditScanLifetimeMs, deleteAllConfirmation, inventoryResetBatchSize, legacyAuditId, scanModes, testScanBarcode } from './scan-commands.js';
import { expirationQueueOrder, formatExpirationEntry, formatExpirationInput, parseExpirationEntry } from './expiration.js';

let cloudAuth = false;
let apiBaseUrl = '';

const categories = ['Pantry', 'Produce', 'Dairy', 'Frozen', 'Beverages', 'Snacks', 'Other'];
const api = async (path, options = {}) => {
  const session = cloudAuth ? await fetchAuthSession() : null;
  const token = session?.tokens?.idToken?.toString();
  const response = await fetch(`${apiBaseUrl}${path}`, { ...options, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...(options.headers || {}) } });
  if (response.ok) return response.json();
  const data = await response.json().catch(() => null);
  const error = new Error(data?.error || 'Something went wrong.');
  error.status = response.status;
  throw error;
};
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const canRetryRequest = error => error instanceof TypeError || error.status === 429 || error.status >= 500;
const shortDate = value => new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(value));
const auditDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' });
const expirationDateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' });

const productLookupPath = barcode => `/api/products/lookup/${encodeURIComponent(barcode)}`;

function Brand({ mobile = false }) {
  return <div className={mobile ? 'mobile-brand' : 'brand'}>
    <span className="brand-mark" aria-hidden="true">F</span>
    <span>food-inventory</span>
  </div>;
}

function ExpirationDateField({ value, onChange, autoFocus, required = true }) {
  function update(event) {
    const input = event.currentTarget;
    const typed = input.value;
    const formatted = formatExpirationInput(typed);
    const cursor = input.selectionStart;
    onChange(formatted);
    if (formatted === typed || cursor === null || cursor === typed.length) return;

    const digitsBefore = typed.slice(0, cursor).replace(/\D/g, '').length;
    const digitPositions = Array.from(formatted.matchAll(/\d/g), digit => digit.index + 1);
    const position = digitsBefore ? digitPositions[digitsBefore - 1] ?? formatted.length : 0;
    requestAnimationFrame(() => {
      if (document.activeElement === input && input.value === formatted) input.setSelectionRange(position, position);
    });
  }
  return <label>Expiration date
    <input type="text" inputMode="numeric" autoComplete="off" required={required} autoFocus={autoFocus} placeholder="MM/DD/YY"
      value={value} onChange={update} />
    <small className="lookup-note">MM/DD/YY or six digits</small>
  </label>;
}

function ProductDialog({ onClose, onSave, existingProduct, initialBarcode = '', initialLocation = 'Pantry', initialCategory, pendingCount = 0, pendingDelta, pendingStock, initialDetails, lookUpOnOpen, expirationRequest }) {
  const startingQuantity = pendingDelta === undefined ? Math.max(1, pendingCount) : Math.max(0, pendingDelta);
  const assigned = totalStock(pendingStock || {});
  const [form, setForm] = useState({
    barcode: existingProduct?.barcode || initialBarcode,
    name: existingProduct?.name || initialDetails?.name || '',
    brand: existingProduct?.brand || initialDetails?.brand || '',
    category: existingProduct?.category || initialCategory || initialDetails?.category || 'Pantry',
    location: expirationRequest ? (scanLocation(initialLocation) || 'Cabinets') : existingProduct?.location || initialLocation,
    quantity: existingProduct?.quantity ?? startingQuantity,
    unit: existingProduct?.unit || 'item',
  });
  const [source, setSource] = useState(initialDetails);
  const [lookup, setLookup] = useState('');
  const [date, setDate] = useState('');
  const [saveError, setSaveError] = useState('');
  const [saving, setSaving] = useState(false);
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
        category: initialCategory || (old.category === 'Pantry' && details.category ? details.category : old.category),
      } : old);
      setSource(details);
    }).catch(() => {});
    return () => controller.abort();
  }, [initialBarcode, initialCategory, initialDetails, lookUpOnOpen]);

  async function findProduct() {
    const barcode = form.barcode.trim();
    if (!barcode) return setLookup('Enter a barcode first.');
    setLookup('Looking up product…');
    try {
      const { details } = await api(productLookupPath(barcode));
      if (!details) return setLookup('No match found. Add the details manually.');
      setForm(old => old.barcode.trim() === barcode ? {
        ...old, name: details.name, brand: details.brand || old.brand, category: initialCategory || details.category || old.category,
      } : old);
      setSource(details);
      setLookup('');
    } catch { setLookup('Lookup unavailable. You can still enter the details manually.'); }
  }
  async function submit(event) {
    event.preventDefault();
    if (saving) return;
    setSaveError('');
    const details = { ...form, ...(existingProduct && { productId: existingProduct.id }) };
    if (form.barcode === initialBarcode && pendingCount > 0) details.pendingDelta = pendingDelta ?? pendingCount;
    if (expirationRequest) {
      if (date.trim() || !expirationRequest.afterAdd) {
        details.expirationDate = parseExpirationEntry(date);
        if (!details.expirationDate) return setSaveError('Enter a valid expiration date in MM/DD/YY format.');
      }
      details.expirationRequestId = expirationRequest.id;
    }
    setSaving(true);
    try { await onSave(details); }
    catch (err) { setSaveError(err.message); }
    finally { setSaving(false); }
  }
  return <div className="scrim" onMouseDown={e => !saving && e.target === e.currentTarget && onClose()}>
    <form className="dialog" role="dialog" aria-modal="true" aria-labelledby="product-heading" onSubmit={submit}>
      <div className="dialog-top"><div><span className="eyebrow">YOUR INVENTORY</span><h2 id="product-heading">{existingProduct ? 'Edit food' : 'Add a food'}</h2></div><button type="button" className="close-btn" onClick={onClose} disabled={saving} aria-label="Close">×</button></div>
      <p className="muted">{existingProduct ? 'Update the food details. Use the row controls to change stock.' : expirationRequest ? 'Add the scanned product and its expiration date.' : 'Save it once, then every scan can update its quantity.'}</p>
      <label>Barcode <div className="lookup-row"><input value={form.barcode} readOnly={Boolean(expirationRequest || existingProduct)} onChange={e => set('barcode', e.target.value)} placeholder="Scan or enter a barcode" />{!existingProduct && <button className="button button-light" type="button" onClick={findProduct}>Look up</button>}</div></label>
      {lookup && <div className="lookup-note">{lookup}</div>}
      {source && source.code.replace(/^0+/, '') === form.barcode.trim().replace(/^0+/, '') &&
        <div className="lookup-note">Details from <a href={`https://world.openfoodfacts.org/product/${source.code}`} target="_blank" rel="noreferrer">Open Food Facts</a>. Review before saving.</div>}
      <label>Food name<input required autoFocus value={form.name} onChange={e => set('name', e.target.value)} placeholder="e.g. Rolled oats" /></label>
      <div className="form-grid"><label>Brand<input value={form.brand} onChange={e => set('brand', e.target.value)} placeholder="Optional" /></label><label>Category<select value={form.category} onChange={e => set('category', e.target.value)}>{categories.map(c => <option key={c}>{c}</option>)}</select></label></div>
      {!existingProduct && <><div className="form-grid"><label>Starting amount<input type="number" min="0" step="1" value={form.quantity} readOnly={assigned > 0} onChange={e => set('quantity', e.target.value)} /></label><label>Unit<input value={form.unit} onChange={e => set('unit', e.target.value)} placeholder="item, bag, jar…" /></label></div>
        {assigned > 0 && <p className="lookup-note">Scanned to {stockSummary(pendingStock)}</p>}
        {(assigned === 0 || assigned < startingQuantity) && <label>{expirationRequest ? 'Add to' : assigned ? 'Store unassigned scans in' : 'Stored in'}
          {expirationRequest
            ? <select value={form.location} required onChange={e => set('location', e.target.value)}>{scanLocations.map(location => <option key={location}>{location}</option>)}</select>
            : <input value={form.location} onChange={e => set('location', e.target.value)} />}
        </label>}
      </>}
      {expirationRequest && <ExpirationDateField value={date} onChange={setDate} required={!expirationRequest.afterAdd} />}
      {saveError && <p className="error-banner" role="alert">{saveError}</p>}
      <div className="dialog-actions"><button type="button" className="button button-light" disabled={saving} onClick={onClose}>Cancel</button><button className="button button-primary" type="submit" disabled={saving}>{saving ? 'Saving…' : existingProduct ? 'Save changes' : 'Save food'}</button></div>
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
        apiBaseUrl = config.apiBaseUrl || '';
        Amplify.configure({ Auth: { Cognito: { userPoolId: config.userPoolId, userPoolClientId: config.userPoolClientId, loginWith: { email: true } } } });
        cognitoUserPoolsTokenProvider.setKeyValueStorage(import.meta.env.MODE === 'ios' ? defaultStorage : sessionStorage);
        return getCurrentUser().then(setUser).catch(() => setUser(null));
      }
      setUser(null);
    }).catch(() => setUser(null));
  }, []);
  if (user === undefined) return <div className="auth-loading">Opening your inventory…</div>;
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
        else setError('This sign-in step is not supported yet. Contact the person who set up your inventory.');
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
      <Brand/>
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
        fail('food-inventory sign-in could not be loaded. Refresh to try again.');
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

  if (session === undefined) return <div className="auth-loading">Opening your inventory…</div>;
  if (session) return React.cloneElement(children, {
    signedInEmail: session.payload.email || 'Household account',
    onSignOut: async () => { await signOut(); setSession(null); },
  });
  return <main className="auth-screen">
    <section className="auth-card">
      <Brand/>
      <h1>Welcome back</h1>
      <p>Sign in to see your household inventory.</p>
      {error && <div className="error-banner" role="alert">{error}</div>}
      {configured && <button className="button button-primary" type="button" onClick={openSignIn} disabled={busy}>Sign in with AWS</button>}
    </section>
  </main>;
}

function CameraDialog({ onClose, onScan, location, audit, expiration, error }) {
  const video = useRef(null);
  const [message, setMessage] = useState('Starting camera…');
  const continuous = Boolean(audit);
  async function preferIOSMacroZoom(track) {
    const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent)
      || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    if (!isIOS || !track?.getCapabilities || !track.applyConstraints) return;
    const zoom = track.getCapabilities().zoom;
    if (!zoom || zoom.min > 2 || zoom.max < 2) return;
    await track.applyConstraints({ advanced: [{ zoom: 2 }] }).catch(() => {});
  }
  useEffect(() => {
    let stream;
    let controls;
    let active = true;
    let timer;
    let previousCode;
    let missedFrames = 0;
    function acceptCode(code) {
      if (!active || !code) return;
      missedFrames = 0;
      if (code === previousCode) return;
      previousCode = code;
      if (!continuous) active = false;
      onScan(code);
    }
    async function startZXing() {
      const { BrowserMultiFormatReader } = await import('@zxing/browser');
      if (!active || !video.current) return;
      const reader = new BrowserMultiFormatReader();
      controls = await reader.decodeFromConstraints(
        { video: { facingMode: { ideal: 'environment' } }, audio: false },
        video.current,
        result => {
          if (result) acceptCode(result.getText());
          else if (++missedFrames >= 3) previousCode = undefined;
        },
      );
      if (!active) {
        controls.stop();
        return;
      }
      await preferIOSMacroZoom(video.current.srcObject?.getVideoTracks?.()[0]);
      setMessage(continuous ? 'Move the barcode out of view between items.' : 'Point the camera at a barcode');
    }
    function cameraErrorMessage(cameraError) {
      if (cameraError?.name === 'NotAllowedError' || cameraError?.name === 'PermissionDeniedError') {
        return 'Allow camera access in your browser or iOS Settings, then try again.';
      }
      if (cameraError?.name === 'NotFoundError') return 'No camera was found. Use the scan field or manual entry instead.';
      return 'Camera access is unavailable. Use an HTTPS page and allow camera access, or use the scan field.';
    }
    (async () => {
      try {
        if (typeof window.BarcodeDetector !== 'function' || !navigator.mediaDevices?.getUserMedia) {
          await startZXing();
          return;
        }
        const detector = new window.BarcodeDetector({ formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'qr_code'] });
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
        if (!active || !video.current) return stream.getTracks().forEach(track => track.stop());
        video.current.srcObject = stream;
        await preferIOSMacroZoom(stream.getVideoTracks()[0]);
        await video.current.play();
        if (!active) return;
        setMessage(continuous ? 'Move the barcode out of view between items.' : 'Point the camera at a barcode');
        async function detect() {
          if (!active) return;
          try {
            if (video.current.readyState >= 2) {
              const codes = await detector.detect(video.current);
              if (!active) return;
              const code = codes[0]?.rawValue;
              if (code) {
                acceptCode(code);
              } else if (++missedFrames >= 3) {
                previousCode = undefined;
              }
            }
          } catch { /* Keep scanning while the camera focuses. */ }
          if (active) timer = window.setTimeout(detect, 280);
        }
        detect();
      } catch (cameraError) {
        if (active) setMessage(cameraErrorMessage(cameraError));
      }
    })();
    return () => {
      active = false;
      window.clearTimeout(timer);
      controls?.stop();
      stream?.getTracks().forEach(track => track.stop());
      if (video.current) video.current.srcObject = null;
    };
  }, [continuous, onScan]);
  return <div className="scrim" onMouseDown={e => e.target === e.currentTarget && onClose()}>
    <section className="dialog camera-dialog" role="dialog" aria-modal="true" aria-labelledby="camera-title">
      <div className="dialog-top"><h2 id="camera-title">{audit ? 'Audit barcodes' : expiration ? 'Scan to set an expiration date' : location ? `Scan to ${location}` : 'Scan a barcode'}</h2><button className="close-btn" onClick={onClose} aria-label="Close camera">×</button></div>
      <video ref={video} muted playsInline />
      <div className="scan-frame" />
      <p className="camera-message">{message}</p>
      {error && <p className="camera-error" role="alert">{error}</p>}
    </section>
  </div>;
}

function ExpirationDialog({ request, onResolve, onAdd, onAddFromOpenFoodFacts, onLater }) {
  const [date, setDate] = useState(() => formatExpirationEntry(request.expirationDate));
  const [openFoodFactsDetails, setOpenFoodFactsDetails] = useState(request.openFoodFactsDetails || null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    if (request.productName || openFoodFactsDetails) return;
    let active = true;
    api(productLookupPath(request.barcode)).then(({ details }) => {
      if (!active) return;
      if (details) setOpenFoodFactsDetails(details);
      else onAdd(request, { lookUpOnOpen: false });
    }).catch(() => {
      if (active) onAdd(request, { lookUpOnOpen: false });
    });
    return () => { active = false; };
  }, [request.id, request.barcode, request.productName, openFoodFactsDetails]);
  async function resolve(expirationDate) {
    if (saving) return;
    setSaving(true);
    setError('');
    try { await onResolve(request, expirationDate); }
    catch (err) { setError(err.message); }
    finally { setSaving(false); }
  }
  const found = Boolean(request.productName);
  const foundOnOpenFoodFacts = Boolean(openFoodFactsDetails);
  const hasProduct = found || foundOnOpenFoodFacts;
  async function saveDate(expirationDate) {
    if (!expirationDate) return;
    if (openFoodFactsDetails) {
      setSaving(true);
      setError('');
      try { await onAddFromOpenFoodFacts(request, openFoodFactsDetails, expirationDate); }
      catch (err) { setError(err.message); }
      finally { setSaving(false); }
      return;
    }
    resolve(expirationDate);
  }
  return <div className="scrim">
    <section className="dialog" role="dialog" aria-modal="true" aria-labelledby="expiration-heading">
      <h2 id="expiration-heading">{hasProduct ? request.expirationDate ? 'Edit expiration date' : 'Add expiration date' : 'Looking up product…'}</h2>
      {found && <p className="expiration-product"><strong>{request.productName}</strong><code>{request.barcode}</code></p>}
      <form onSubmit={event => {
        event.preventDefault();
        const expirationDate = parseExpirationEntry(date);
        if (!expirationDate) return setError('Enter a valid expiration date in MM/DD/YY format.');
        saveDate(expirationDate);
      }}>
        {hasProduct && <ExpirationDateField value={date} onChange={setDate} autoFocus />}
        {error && <p className="error-banner" role="alert">{error}</p>}
        <div className="dialog-actions">
          <button type="button" className="button button-light" disabled={saving} onClick={onLater}>Later</button>
          {found && <button type="button" className="button button-light" disabled={saving} onClick={() => resolve()}>Skip</button>}
          {hasProduct && <button type="submit" className="button button-primary" disabled={saving}>{saving ? 'Saving…' : 'Save date'}</button>}
        </div>
      </form>
    </section>
  </div>;
}

function DeleteInventoryDialog({ reset, onClose, onDelete, onComplete }) {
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
    <p>This permanently deletes every product, stock history, audit result, pending scan, expiration request, and scan replay receipt. Scanner settings are kept, and the scanner returns to Add mode.</p>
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

function stockSummary(stock) {
  return Object.entries(stock || {}).map(([location, quantity]) => `${location} × ${quantity}`).join(' · ');
}

function App({ signedInEmail, onSignOut }) {
  const [data, setData] = useState({ products: [], events: [], pendingScans: [] });
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('All foods');
  const [expirationCategory, setExpirationCategory] = useState('Pantry');
  const [locationFilter, setLocationFilter] = useState('');
  const [scannerSettings, setScannerSettings] = useState(() => cloudAuth ? null : { mode: 'add' });
  const [expirationLocation, setExpirationLocation] = useState('Cabinets');
  const [savingScanner, setSavingScanner] = useState(false);
  const [clearingPendingScans, setClearingPendingScans] = useState(false);
  const [barcode, setBarcode] = useState('');
  const [dialog, setDialog] = useState(null);
  const [toast, setToast] = useState('');
  const [toastKey, setToastKey] = useState(0);
  const [scannerPopup, setScannerPopup] = useState(null);
  const [audit, setAudit] = useState({ auditId: legacyAuditId, auditScans: [], auditMisses: [] });
  const [auditFeedError, setAuditFeedError] = useState(false);
  const [expirationRequests, setExpirationRequests] = useState([]);
  const [manualExpirationRequest, setManualExpirationRequest] = useState(null);
  const [expirationActionBarcode, setExpirationActionBarcode] = useState(null);
  const [deferredExpirationIds, setDeferredExpirationIds] = useState(new Set());
  const [expirationQueueError, setExpirationQueueError] = useState(false);
  const scanInput = useRef(null);
  const scanQueue = useRef(Promise.resolve());
  const stateRequestId = useRef(0);
  const scannerRequestId = useRef(0);
  const scannerWrite = useRef(false);
  const readAuditReport = useRef(false);
  const expirationQueueRevision = useRef(0);
  const resolvedExpirationIds = useRef(new Set());
  const auditIdRef = useRef(legacyAuditId);
  const scannerEventIds = useRef(new Set());
  const scannerEventsReady = useRef(false);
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
      setError(cloudAuth ? `Could not load inventory. ${error.message}` : 'Could not connect to the inventory server. Start the app server and try again.');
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
    if (!cloudAuth) return;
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
  }, [refreshScanner]);
  useEffect(() => {
    if (!cloudAuth) return;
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
  }, [refresh]);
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
  const filtered = stockRows.filter(p =>
    (category === 'All foods' || p.category === category) &&
    (!locationFilter || p.location === locationFilter) &&
    `${p.name} ${p.brand} ${p.barcode} ${p.location}`.toLowerCase().includes(query.toLowerCase()),
  );
  const total = data.products.reduce((sum, p) => sum + Number(p.quantity || 0), 0);
  const low = data.products.filter(p => p.quantity > 0 && p.quantity <= 2).length;
  const action = scannerSettings?.mode || 'add';
  const auditing = action === 'audit';
  const settingExpiration = action === 'expiration';
  const showExpirationQueue = settingExpiration;
  const { auditScans, auditMisses } = audit;
  useEffect(() => {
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
            setExpirationRequests(expirationRequests.filter(request => !resolvedExpirationIds.current.has(request.id)));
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
  }, [showExpirationQueue]);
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
  }, [refresh, applyAudit]);
  function submitScan(event) {
    event.preventDefault();
    if (submitDisabled) return;
    scan(barcode, action, activeDestination);
    setBarcode('');
    scanInput.current?.focus();
  }
  async function chooseScanMode(mode, location) {
    if (!scannerSettings || scannerWrite.current) return;
    const stopping = mode === 'stop_audit';
    if (!cloudAuth && !stopping) {
      setScannerSettings({ mode, location: location || rememberedLocation });
      scanInput.current?.focus();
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
      requestAnimationFrame(() => scanInput.current?.focus());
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
    setDeferredExpirationIds(new Set());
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
  function addExpirationProduct(request, { lookUpOnOpen } = {}) {
    const pending = data.pendingScans.find(item => item.barcode === request.barcode);
    setDialog({
      type: 'product', barcode: request.barcode, expirationRequest: request,
      initialLocation: expirationLocation, initialCategory: expirationCategory, pendingCount: pending?.count, pendingDelta: pending?.delta,
      pendingStock: pending?.stockByLocation, details: pending?.productDetails,
      lookUpOnOpen: lookUpOnOpen ?? (!pending?.lookupAfter || pending.lookupAfter <= Date.now()),
    });
  }
  async function addExpirationProductFromOpenFoodFacts(request, details, expirationDate) {
    const pending = data.pendingScans.find(item => item.barcode === request.barcode);
    await saveProduct({
      barcode: request.barcode,
      name: details.name,
      brand: details.brand || '',
      category: expirationCategory,
      location: expirationLocation,
      quantity: Math.max(1, pending?.count || 1),
      unit: 'item',
      pendingDelta: pending?.delta,
      expirationRequestId: request.id,
      expirationDate,
    });
  }
  function forgetExpirationRequest(id) {
    expirationQueueRevision.current += 1;
    const recent = resolvedExpirationIds.current;
    recent.add(id);
    if (recent.size > 200) recent.delete(recent.values().next().value);
    setExpirationRequests(current => current.filter(item => item.id !== id));
  }
  async function resolveExpiration(request, expirationDate) {
    await api('/api/scans', {
      method: 'POST',
      body: JSON.stringify({
        action: expirationDate ? 'save_expiration' : 'skip_expiration',
        barcode: request.barcode, requestId: request.id, expirationDate,
      }),
    });
    forgetExpirationRequest(request.id);
    setManualExpirationRequest(current => current?.id === request.id ? null : current);
    if (expirationDate) {
      setData(current => ({ ...current, products: current.products.map(
        product => product.barcode === request.barcode ? { ...product, expirationDate } : product,
      ) }));
      announce(`Expiration date saved for ${request.productName}`);
    }
    requestAnimationFrame(() => {
      if (!document.getElementById('expiration-heading')) scanInput.current?.focus();
    });
  }
  async function requestExpirationDate(product) {
    setExpirationActionBarcode(product.barcode);
    setError('');
    try {
      const result = await api('/api/scans', {
        method: 'POST', body: JSON.stringify({ action: 'expiration', barcode: product.barcode }),
      });
      if (result.status !== 'expiration_requested' || !result.request) {
        throw new Error('The expiration request could not be opened. Try again.');
      }
      const request = { ...result.request, productName: product.name, expirationDate: product.expirationDate ?? result.request.expirationDate };
      expirationQueueRevision.current += 1;
      setExpirationRequests(current => [...current.filter(item => item.id !== request.id), request].sort(expirationQueueOrder));
      setDeferredExpirationIds(current => {
        const next = new Set(current);
        next.delete(request.id);
        return next;
      });
      setManualExpirationRequest(request);
    } catch (err) {
      setError(err.message);
    } finally {
      setExpirationActionBarcode(null);
    }
  }
  function laterExpiration(request) {
    if (manualExpirationRequest?.id === request.id) {
      if (settingExpiration) setDeferredExpirationIds(current => new Set([...current, request.id]));
      setManualExpirationRequest(null);
      return;
    }
    setDeferredExpirationIds(new Set(expirationRequests.map(item => item.id)));
  }
  const cameraScan = React.useCallback(code => {
    if (!auditing) setDialog(null);
    if (!scanDisabled) scan(code, action, activeDestination);
  }, [action, activeDestination, auditing, scan, scanDisabled]);
  const latest = data.events.slice(0, 5);
  const modeExpirationRequests = showExpirationQueue ? expirationRequests.filter(request => settingExpiration || request.afterAdd) : [];
  let expirationPrompt = manualExpirationRequest || modeExpirationRequests.find(request => !deferredExpirationIds.has(request.id));
  if (expirationPrompt && !expirationPrompt.productName) {
    const product = data.products.find(product => product.barcode === expirationPrompt.barcode);
    if (product) expirationPrompt = { ...expirationPrompt, productName: product.name, expirationDate: product.expirationDate };
  }
  const hasFilters = query || locationFilter || category !== 'All foods';
  return <div className="app-shell">
    <aside className="sidebar"><Brand/><div className="side-label">YOUR HOME</div><button className="nav-item active"><span>▦</span> Inventory <b>{data.products.length}</b></button><button className="nav-item" onClick={() => document.getElementById('recent')?.scrollIntoView({ behavior: 'smooth' })}><span>◷</span> Recent activity</button><div className="sidebar-bottom"><div className="server-status"><span className="status-dot"/><div><strong>Inventory saved</strong><small>{cloudAuth ? 'Shared household' : 'On this Mac'}</small></div></div>{signedInEmail && <button className="signout-button" onClick={onSignOut}>Sign out · {signedInEmail}</button>}<div className="sidebar-note">A little more organized,<br/>one scan at a time.</div></div></aside>
    <main className="main"><header className="topbar"><Brand mobile/><div className="topbar-right"><span className="date-label">YOUR KITCHEN INVENTORY</span>
      {import.meta.env.MODE === 'ios' && signedInEmail
        ? <button className="button button-light" type="button" onClick={onSignOut}>Sign out</button>
        : <button className="avatar">A</button>}
    </div></header>
      <div className="content"><div className="welcome-row"><div><div className="eyebrow">HOME INVENTORY</div><h1>Your inventory, <em>at a glance.</em></h1><p className="subtitle">Keep track of what you have and what’s running low.</p></div><div className="welcome-art" aria-hidden="true"><span>🥬</span><span>🥫</span><span>🍋</span></div></div>
        <section className="scan-panel">
          <div className="scan-header">
            <div className="scan-copy">
              <div className="scan-icon" aria-hidden="true">⌕</div>
              <div>
                <h2>Quick scan</h2>
                <p role="status">{!cloudAuth
                  ? 'Scan a barcode or enter it below to update stock.'
                  : savingScanner ? 'Setting Eyoyo mode…'
                    : !scannerSettings ? 'Checking Eyoyo mode…'
                      : `Eyoyo · ${scannerLabel}`}</p>
              </div>
            </div>
            <div className="scan-actions">
              <div className="segmented" role="group" aria-label="Scan action">
                <button className={action === 'add' ? 'selected' : ''} aria-pressed={action === 'add'} disabled={scannerBusy} onClick={() => chooseScanMode('add')}>＋ Add</button>
                <button className={action === 'remove' ? 'selected remove-selected' : ''} aria-pressed={action === 'remove'} disabled={scannerBusy} onClick={() => chooseScanMode('remove')}>− Remove</button>
                <button className={auditing ? 'selected' : ''} aria-pressed={auditing} disabled={scannerBusy} onClick={() => chooseScanMode('audit')}>Audit</button>
                <button className={settingExpiration ? 'selected' : ''} aria-pressed={settingExpiration} disabled={scannerBusy} onClick={() => chooseScanMode('expiration')}>Expiration</button>
              </div>
              <button className="button button-camera" disabled={scanDisabled} onClick={() => setDialog({ type: 'camera' })}><span aria-hidden="true">▣</span> Camera</button>
            </div>
          </div>
          {action === 'add' && <div className="scan-destination" role="group" aria-label="Add scans to">
            <span>Add to</span>
            <div>
              {scanLocations.map(location => <button type="button" key={location} aria-pressed={activeDestination === location} disabled={scannerBusy} onClick={() => chooseScanMode('add', location)}>{location}</button>)}
            </div>
          </div>}
          {settingExpiration && <>
            <div className="scan-destination" role="group" aria-label="Storage location for new foods">
              <span>Add to</span>
              <div>
                {scanLocations.map(location => <button type="button" key={location} aria-pressed={expirationLocation === location} disabled={scannerBusy} onClick={() => setExpirationLocation(location)}>{location}</button>)}
              </div>
            </div>
            <div className="scan-destination" role="group" aria-label="Category for new foods">
              <span>New foods</span>
              <div>
                {categories.map(item => <button type="button" key={item} aria-pressed={expirationCategory === item} disabled={scannerBusy} onClick={() => setExpirationCategory(item)}>{item}</button>)}
              </div>
            </div>
          </>}
          <form className="scan-form" onSubmit={submitScan}>
            <span className="input-scan-icon" aria-hidden="true">⌕</span>
            <input ref={scanInput} value={barcode} onChange={e => setBarcode(e.target.value)} placeholder="Scan barcode or type it here…" aria-label="Barcode" />
            <button type="submit" className="button button-dark" disabled={submitDisabled}>{scanLabel} <span aria-hidden="true">↗</span></button>
          </form>
          {modeExpirationRequests.some(request => deferredExpirationIds.has(request.id)) &&
            <button type="button" className="button button-light" onClick={() => setDeferredExpirationIds(new Set())}>Review expiration dates</button>}
          <div className="scan-hint"><span className="kbd" aria-hidden="true">↵</span>{savingScanner
            ? 'Wait for the Eyoyo mode to update before scanning.'
            : action === 'add'
              ? activeDestination ? `Keep scanning to add items to ${activeDestination}.` : 'Choose Fridge, Freezer, or Cabinets before scanning.'
              : auditing ? 'Each scan appears below with its inventory match.'
                : settingExpiration
                  ? expirationQueueError ? 'Could not load expiration scans.' : 'Scan a product to open its expiration date picker.'
                  : rememberedLocation ? `Add mode resumes in ${rememberedLocation}.` : 'Scan a barcode to remove one item.'}</div>
        </section>
        {error && <div className="error-banner">{error}<button onClick={() => setError('')}>Dismiss</button></div>}
        {auditing && <section className="audit-feed" aria-labelledby="audit-feed-heading">
          <div className="audit-feed-header">
            <h3 id="audit-feed-heading">Recent audit scans</h3>
            <span role="status">{auditFeedError
              ? cloudAuth ? 'Could not refresh scans. Retrying…' : 'Could not load recent scans.'
              : 'Updates automatically'}</span>
            <button type="button" className="button button-light" disabled={scannerBusy} onClick={() => chooseScanMode('stop_audit')}>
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
        <div className="stats-grid"><div className="stat-card"><div className="stat-top"><span>ITEMS IN STOCK</span><span className="stat-icon green">▤</span></div><strong>{total}</strong><small>across {data.products.length} foods</small></div><div className="stat-card"><div className="stat-top"><span>FOODS TRACKED</span><span className="stat-icon yellow">◉</span></div><strong>{data.products.length}</strong><small>unique products</small></div><div className="stat-card"><div className="stat-top"><span>RUNNING LOW</span><span className="stat-icon peach">⌄</span></div><strong>{low}</strong><small>{low ? '2 or fewer in stock' : 'you’re all stocked up'}</small></div><div className="stat-card tip-card"><div className="tip-star">✳</div><div><strong>Small steps add up.</strong><p>Scan groceries as they come in, and your inventory stays in sync.</p></div></div></div>
        <section className="inventory-section">
          <div className="section-head"><div><div className="eyebrow">THE SHELVES</div><h2>Your foods <span className="count-pill">{new Set(filtered.map(product => product.id)).size}</span></h2></div><button className="button button-primary" onClick={() => setDialog({ type: 'product', barcode: '' })}><span>＋</span> Add food</button></div>
          <div className="toolbar">
            <div className="search-wrap"><span>⌕</span><input value={query} onChange={e => setQuery(e.target.value)} placeholder="Search your inventory" /></div>
            <label className="filter-wrap"><span>Category</span><select aria-label="Filter by category" value={category} onChange={e => setCategory(e.target.value)}><option>All foods</option>{categories.map(c => <option key={c}>{c}</option>)}</select></label>
            <label className="filter-wrap"><span>Location</span><select aria-label="Filter by location" value={locationFilter} onChange={e => setLocationFilter(e.target.value)}><option value="">All locations</option>{locationOptions.map(location => <option key={location}>{location}</option>)}</select></label>
          </div>
          {data.pendingScans.length > 0 && <div className="pending-box">
            <div className="pending-box-heading"><div><strong>{data.pendingScans.length} pending scan{data.pendingScans.length > 1 ? 's' : ''}</strong><p>Add details for barcodes that haven’t been matched automatically.</p></div><button type="button" className="button button-light" disabled={clearingPendingScans} onClick={clearPendingScans}>{clearingPendingScans ? 'Clearing…' : 'Clear pending scans'}</button></div>
            <div className="pending-list">{data.pendingScans.map(item => <button key={item.id} onClick={() => setDialog({
              type: 'product', barcode: item.barcode, pendingCount: item.count, pendingDelta: item.delta,
              pendingStock: item.stockByLocation, details: item.productDetails, lookUpOnOpen: !item.lookupAfter || item.lookupAfter <= Date.now(),
            })}>
              {item.productDetails ? <strong>{item.productDetails.name}</strong> : <code>{item.barcode}</code>}
              <span>{item.count} scan{item.count === 1 ? '' : 's'}{Object.keys(item.stockByLocation || {}).length > 0 && ` · ${stockSummary(item.stockByLocation)}`} · {item.productDetails ? 'Review match' : 'Add details'} →</span>
            </button>)}</div>
          </div>}
          {filtered.length === 0 ? <div className="empty-state"><div className="empty-illustration">🥣</div><h3>{hasFilters ? 'No foods found' : 'Your inventory is ready'}</h3><p>{hasFilters ? 'Try another search or change the filters.' : 'Add your first food, or scan a barcode to get started.'}</p>{!data.products.length && <button className="button button-primary" onClick={() => setDialog({ type: 'product', barcode: '' })}>＋ Add your first food</button>}</div>
            : <div className="product-list">
              <div className="list-heading"><span>FOOD</span><span>LOCATION</span><span>IN STOCK</span><span>UPDATE</span></div>
              {filtered.map((product, i) => <article className="product-row" key={JSON.stringify([product.id, product.location])}>
                <div className="food-cell"><div className={`food-emoji tone-${i % 5}`}>{foodEmoji(product.category)}</div><div><button type="button" className="food-edit-button" aria-label={`Edit ${product.name}`} onClick={() => setDialog({ type: 'product', product })}><strong>{product.name}</strong><span aria-hidden="true">✎</span></button><small>{[product.brand, product.category, product.barcode].filter(Boolean).join(' · ')}{product.catalogCode && <> · <a href={`https://world.openfoodfacts.org/product/${product.catalogCode}`} target="_blank" rel="noreferrer">Open Food Facts</a></>}</small>{product.expirationDate
                  ? <small>Expires <time dateTime={product.expirationDate}>{expirationDateFormat.format(new Date(`${product.expirationDate}T00:00:00Z`))}</time></small>
                  : filtered.findIndex(item => item.id === product.id) === i && <button type="button" className="expiration-add" aria-label={`Add expiration date for ${product.name}`} disabled={expirationActionBarcode === product.barcode} onClick={() => requestExpirationDate(product)}>{expirationActionBarcode === product.barcode ? 'Opening date picker…' : 'Add expiration date'}</button>}</div></div>
                <div className="location-cell"><span className="pin" aria-hidden="true">⌖</span>{product.location}</div>
                <div className="quantity-cell"><strong>{product.quantity}</strong><small>{product.unit}{product.quantity === 1 ? '' : 's'}</small>{product.quantity > 0 && product.quantity <= 2 && <span className="low-badge">LOW</span>}</div>
                <div className="row-actions">
                  <button aria-label={`Remove one ${product.name} from ${product.location}`} onClick={() => changeStock(product, -1)}>−</button>
                  <button aria-label={`Add one ${product.name} to ${product.location}`} onClick={() => changeStock(product, 1)}>＋</button>
                </div>
              </article>)}
            </div>}
        </section>
        <section className="recent-section" id="recent"><div className="section-head compact-head"><div><div className="eyebrow">JUST HAPPENED</div><h2>Recent activity</h2></div><span className="muted">Latest 5 updates</span></div>{latest.length ? <div className="activity-list">{latest.map(event => <div className="activity-row" key={event.id}><span className={`activity-symbol ${event.delta >= 0 ? 'plus' : 'minus'}`}>{event.delta >= 0 ? '＋' : '−'}</span><div><strong>{event.productName}</strong><small>{event.source === 'scanner' ? 'Scanner' : event.source === 'setup' ? 'Initial stock' : 'Inventory update'}{event.location && ` · ${event.location}`} · {shortDate(event.at)}</small></div><b className={event.delta >= 0 ? 'delta-positive' : 'delta-negative'}>{event.delta > 0 ? '+' : ''}{event.delta}</b></div>)}</div> : <div className="activity-empty">Stock changes will show up here.</div>}</section>
        {data.inventoryReset && <section className="inventory-admin" aria-labelledby="inventory-admin-heading">
          <h2 id="inventory-admin-heading">Admin</h2>
          <button type="button" className="button button-light" onClick={() => {
            setDialog({ type: 'delete-inventory', reset: data.inventoryReset });
          }}>{data.inventoryReset.active ? 'Finish clearing inventory' : 'Delete all inventory'}</button>
        </section>}
        <footer>Made for the everyday rhythm of a home kitchen <span>✳</span></footer>
      </div>
    </main>
    {dialog?.type === 'product' && <ProductDialog key={dialog.product?.id || dialog.barcode || 'new'} existingProduct={dialog.product} initialBarcode={dialog.barcode} initialLocation={dialog.initialLocation} initialCategory={dialog.initialCategory} pendingCount={dialog.pendingCount} pendingDelta={dialog.pendingDelta} pendingStock={dialog.pendingStock} initialDetails={dialog.details} lookUpOnOpen={dialog.lookUpOnOpen} expirationRequest={dialog.expirationRequest} onClose={() => {
      if (dialog.expirationRequest) {
        const requestId = dialog.expirationRequest.id;
        setDeferredExpirationIds(current => new Set([...current, requestId]));
        setManualExpirationRequest(current => current?.id === requestId ? null : current);
      }
      setDialog(null);
    }} onSave={saveProduct}/>}
    {dialog?.type === 'camera' && <CameraDialog onClose={() => setDialog(null)} onScan={cameraScan} location={activeDestination} audit={auditing} expiration={settingExpiration} error={error}/>}
    {dialog?.type === 'delete-inventory' && <DeleteInventoryDialog reset={dialog.reset} onDelete={deleteInventory}
      onClose={() => { setDialog(null); refresh().catch(err => setError(err.message)); }}
      onComplete={() => { setDialog(null); requestAnimationFrame(() => window.scrollTo(0, 0)); }}
    />}
    {!dialog && !data.inventoryResetInProgress && expirationPrompt && <ExpirationDialog key={expirationPrompt.id} request={expirationPrompt}
      onResolve={resolveExpiration} onAdd={addExpirationProduct} onAddFromOpenFoodFacts={addExpirationProductFromOpenFoodFacts}
      onLater={() => laterExpiration(expirationPrompt)}
    />}
    {scannerPopup && <div className="scanner-popup" role="status" aria-live="polite">
      <span className={`scanner-popup-icon ${scannerPopup.action === 'Added' ? 'plus' : 'minus'}`} aria-hidden="true">{scannerPopup.action === 'Added' ? '＋' : '−'}</span>
      <div><small>SCANNER · {scannerPopup.action.toUpperCase()}</small><strong>{scannerPopup.name}</strong><p>{scannerPopup.action} {scannerPopup.quantity > 1 ? `${scannerPopup.quantity} units` : '1 unit'} {scannerPopup.action === 'Added' ? 'to' : 'from'} {scannerPopup.location}</p></div>
      <button type="button" onClick={() => setScannerPopup(null)} aria-label="Dismiss scanner notification">×</button>
    </div>}
    {toast && <div className="toast" role="status" key={toastKey}><span aria-hidden="true">✓</span><span className="toast-message">{toast}</span><button type="button" onClick={() => setToast('')} aria-label="Dismiss notification">×</button></div>}
  </div>;
}

function foodEmoji(category) { return ({ Pantry: '🌾', Produce: '🥬', Dairy: '🥛', Frozen: '🧊', Beverages: '🧃', Snacks: '🥨', Other: '🥣' })[category] || '🥣'; }

const InventorySignIn = import.meta.env.MODE === 'github-pages' ? PagesSignInGate : SignInGate;
createRoot(document.getElementById('root')).render(<React.StrictMode><InventorySignIn><App/></InventorySignIn></React.StrictMode>);
