import { CognitoJwtVerifier } from 'aws-jwt-verify';
import { parseSpacePath } from '../src/spaces.js';
import { handler as inventoryRoutes } from './aws-handler.mjs';
import { authorizedScanner, json, requestOrigin, scannerPath } from './routes/shared.mjs';

// The function URL has no authorizer, so this entry checks the Cognito ID token
// before it calls the routes. The routes keep reading the claims from
// `requestContext.authorizer.jwt.claims`, the same shape API Gateway supplied.
const unauthorized = () => json(401, { error: 'Sign in again to continue.' });
function preflight(event) {
  const origin = requestOrigin(event);
  return {
    statusCode: 204,
    headers: {
      ...(origin && { 'access-control-allow-origin': origin }),
      'access-control-allow-methods': 'GET, POST, OPTIONS',
      'access-control-allow-headers': 'authorization, content-type',
      'access-control-max-age': '3600',
      vary: 'Origin',
    },
    body: '',
  };
}

function clientIds() {
  return [process.env.COGNITO_CLIENT_ID, process.env.COGNITO_PAGES_CLIENT_ID].filter(Boolean);
}

let verifier;
let verifierConfig = '';

// Verify one ID token from the household user pool. The verifier checks the
// signature, the issuer, the audience, and the expiry. It caches the public
// keys, and this module keeps one verifier for each pool and client set.
export async function verifyIdToken(token) {
  const userPoolId = process.env.COGNITO_USER_POOL_ID;
  const ids = clientIds();
  if (!userPoolId || !ids.length) throw new Error('Cognito settings are missing.');
  const next = `${userPoolId}:${ids.join(',')}`;
  if (!verifier || next !== verifierConfig) {
    verifier = CognitoJwtVerifier.create({ userPoolId, tokenUse: 'id', clientId: ids });
    verifierConfig = next;
  }
  return verifier.verify(token);
}

function bearer(event) {
  const match = /^Bearer\s+(\S+)$/i.exec(event.headers?.authorization || '');
  return match ? match[1] : '';
}

export function createHandler(verify = verifyIdToken) {
  return async event => {
    const method = event.requestContext?.http?.method || 'GET';
    const rawPath = event.rawPath || '';
    const parsed = parseSpacePath(rawPath);
    const path = parsed.ok ? parsed.path : rawPath;
    if (method === 'OPTIONS') return preflight(event);
    if (method === 'GET' && path === '/api/health') return json(200, { ok: true });
    // Home Assistant has no Cognito account; it uses its own scanner token.
    if (method === 'POST' && parsed.ok && path === scannerPath) {
      if (!authorizedScanner(event)) return json(401, { error: 'Unauthorized.' });
      return inventoryRoutes(event);
    }
    const token = bearer(event);
    if (!token) return unauthorized();
    let claims;
    try {
      claims = await verify(token);
    } catch {
      return unauthorized();
    }
    if (!claims) return unauthorized();
    return inventoryRoutes({
      ...event,
      requestContext: { ...(event.requestContext || {}), authorizer: { jwt: { claims } } },
    });
  };
}

export const handler = createHandler();
