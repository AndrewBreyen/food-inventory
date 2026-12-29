import { fetchAuthSession } from 'aws-amplify/auth';

export let cloudAuth = false;
let apiBaseUrl = '';
let unauthorizedHandler = null;
let sessionLoader = fetchAuthSession;

export function configureApi({ authenticated, baseUrl = '', onUnauthorized = null, loadSession = fetchAuthSession }) {
  cloudAuth = authenticated;
  // A Function URL ends with a slash; keep one form so paths never double up.
  apiBaseUrl = baseUrl.replace(/\/+$/, '');
  unauthorizedHandler = onUnauthorized;
  sessionLoader = loadSession;
}

function notifyUnauthorized(error) {
  try { unauthorizedHandler?.(error); } catch { /* Keep the sign-in error. */ }
}

export async function api(path, options = {}) {
  let session = null;
  if (cloudAuth) {
    try { session = await sessionLoader(); }
    catch (error) { notifyUnauthorized(error); throw error; }
  }
  const token = session?.tokens?.idToken?.toString();
  const response = await fetch(`${apiBaseUrl}${path}`, {
    ...options,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(options.headers || {}),
    },
  });
  if (response.ok) return response.json();

  const data = await response.json().catch(() => null);
  const error = new Error(data?.error || 'Something went wrong.');
  error.status = response.status;
  if (response.status === 401) notifyUnauthorized(error);
  throw error;
}

export const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
export const canRetryRequest = error => error instanceof TypeError || error.status === 429 || error.status >= 500;
