import React, { useCallback, useEffect, useState } from 'react';
import { Amplify } from 'aws-amplify';
import { confirmResetPassword, confirmSignIn, fetchAuthSession, getCurrentUser, resetPassword, signIn, signOut } from 'aws-amplify/auth';
import { cognitoUserPoolsTokenProvider } from 'aws-amplify/auth/cognito';
import { defaultStorage, sessionStorage } from 'aws-amplify/utils';
import { Brand } from '../components/Brand.jsx';
import { cloudAuth, configureApi } from '../services/api.js';
import { startInventoryPrefetch } from '../hooks/useInventory.js';
import { clearSessionCache, EXPIRED_SIGN_IN_MESSAGE } from './session-reset.js';
import { fetchRuntimeConfig } from './runtime-config.js';

export function usesNativeStorage(mode) {
  return mode === 'ios' || mode === 'android';
}

export function SignInGate({ children, runtimeConfig }) {
  const [user, setUser] = useState(undefined);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [resetCode, setResetCode] = useState('');
  const [step, setStep] = useState('sign-in');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const changeStep = useCallback(nextStep => {
    setStep(nextStep);
    setPassword('');
    setNewPassword('');
    setResetCode('');
    setError('');
    setNotice('');
    setShowPassword(false);
  }, []);
  useEffect(() => {
    Promise.resolve(runtimeConfig || fetchRuntimeConfig()).then(async config => {
      if (!config?.userPoolId || !config?.userPoolClientId) return setUser(null);
      configureApi({
        authenticated: true,
        baseUrl: config.apiBaseUrl || '',
        onUnauthorized: () => {
          changeStep('sign-in');
          setNotice(EXPIRED_SIGN_IN_MESSAGE);
          setUser(null);
          clearSessionCache();
        },
      });
      Amplify.configure({ Auth: { Cognito: { userPoolId: config.userPoolId, userPoolClientId: config.userPoolClientId, loginWith: { email: true } } } });
      cognitoUserPoolsTokenProvider.setKeyValueStorage(usesNativeStorage(import.meta.env.MODE) ? defaultStorage : sessionStorage);
      try {
        // The inventory request needs the session, so it starts as soon as the
        // session exists and runs beside the sign-in check, not after it.
        const session = await fetchAuthSession();
        if (session?.tokens?.idToken) startInventoryPrefetch();
        setUser(await getCurrentUser());
      } catch {
        setUser(null);
      }
    }).catch(() => setUser(null));
  }, [runtimeConfig, changeStep]);
  if (user === undefined) return <div className="auth-loading">Opening your inventory…</div>;
  if (!cloudAuth) return children;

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
  if (user) return <>{React.cloneElement(children, { signedInEmail: user.signInDetails?.loginId || user.username, onSignOut: async () => { await signOut(); clearSessionCache(); changeStep('sign-in'); setUser(null); } })}</>;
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
        <span className="password-field">
          <input type={showPassword ? 'text' : 'password'} required autoComplete="current-password" value={password} onChange={event => setPassword(event.target.value)} />
          <button type="button" className="password-toggle" aria-pressed={showPassword} aria-label={showPassword ? 'Hide password' : 'Show password'} onClick={() => setShowPassword(shown => !shown)}>{showPassword ? 'Hide' : 'Show'}</button>
        </span>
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

