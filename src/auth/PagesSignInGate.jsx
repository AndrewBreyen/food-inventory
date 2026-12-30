import React, { useEffect, useState } from 'react';
import { Amplify } from 'aws-amplify';
import { fetchAuthSession, signInWithRedirect, signOut } from 'aws-amplify/auth';
import { cognitoUserPoolsTokenProvider } from 'aws-amplify/auth/cognito';
import { Hub, sessionStorage } from 'aws-amplify/utils';
import { Brand } from '../components/Brand.jsx';
import { configureApi } from '../services/api.js';
import { startInventoryPrefetch } from '../hooks/useInventory.js';
import { clearSessionCache, EXPIRED_SIGN_IN_MESSAGE } from './session-reset.js';
import { fetchRuntimeConfig } from './runtime-config.js';

export function PagesSignInGate({ children, runtimeConfig }) {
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
        if (controller.signal.aborted) return;
        const token = auth.tokens?.idToken ?? null;
        // The inventory request needs the session, so it starts here and runs
        // while the app renders its first screen.
        if (token) startInventoryPrefetch();
        setSession(token);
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
        const config = await (runtimeConfig || fetchRuntimeConfig());
        if (controller.signal.aborted) return;
        if (!config) throw new Error('Missing runtime configuration');
        const apiUrl = new URL(config.apiBaseUrl);
        const siteUrl = new URL(config.siteUrl);
        if (apiUrl.protocol !== 'https:' || siteUrl.href !== new URL(import.meta.env.BASE_URL, window.location.origin).href ||
            !config.authDomain?.endsWith('.amazoncognito.com') || !config.userPoolId || !config.userPoolClientId) {
          throw new Error('Invalid runtime configuration');
        }
        configureApi({
          authenticated: true,
          baseUrl: apiUrl.origin,
          onUnauthorized: () => {
            clearSessionCache();
            setError(EXPIRED_SIGN_IN_MESSAGE);
            setSession(null);
          },
        });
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
  }, [runtimeConfig]);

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
    onSignOut: async () => { await signOut(); clearSessionCache(); setSession(null); },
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

