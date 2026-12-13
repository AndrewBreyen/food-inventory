import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { json } from './shared.mjs';

const pagePaths = ['/', '/dashboard', '/scan', '/items'];
const assetPath = /^\/assets\/[A-Za-z0-9_.-]+\.(js|css|svg)$/;
const contentTypes = {
  html: 'text/html; charset=utf-8',
  json: 'application/json',
  js: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  svg: 'image/svg+xml',
};

export const isSitePath = path => path === '/runtime-config.json' || pagePaths.includes(path) || assetPath.test(path);

// Serves the built website from the Lambda package.
export async function serveWebsite(path) {
  if (path === '/runtime-config.json') {
    const { WEB_USER_POOL_ID: userPoolId, WEB_USER_POOL_CLIENT_ID: userPoolClientId } = process.env;
    if (userPoolId && userPoolClientId) return json(200, { userPoolId, userPoolClientId });
  }
  const file = pagePaths.includes(path) ? 'index.html' : path.slice(1);
  const contentType = contentTypes[file.split('.').at(-1)];
  try {
    const body = await readFile(join(__dirname, 'site', file), 'utf8');
    return {
      statusCode: 200,
      headers: {
        'content-type': contentType,
        'cache-control': file.startsWith('assets/') ? 'public, max-age=31536000, immutable' : 'no-store',
        'x-content-type-options': 'nosniff',
      },
      body,
    };
  } catch (error) {
    if (error.code === 'ENOENT') return json(404, { error: 'Not found.' });
    throw error;
  }
}
