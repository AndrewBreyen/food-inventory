export const categories = ['Pantry', 'Produce', 'Dairy', 'Meat & seafood', 'Bakery', 'Frozen', 'Beverages', 'Snacks', 'Condiments', 'Other'];

export const appPages = [
  { id: 'dashboard', label: 'Dashboard', icon: '▦' },
  { id: 'scan', label: 'Scan', icon: '⌕' },
  { id: 'items', label: 'Item list', icon: '☷' },
  { id: 'waste', label: 'Waste', icon: '♻' },
  { id: 'profile', label: 'Profile', icon: '◉' },
];

// Vite supplies the base URL; Node reads the fallback so tests can load this module.
const baseUrl = import.meta.env?.BASE_URL ?? '/';
const appBasePath = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;

export const pageUrl = page => `${appBasePath}${page}`;

export function pageFromPath(pathname, basePath = appBasePath) {
  const relativePath = pathname.startsWith(basePath) ? pathname.slice(basePath.length) : pathname.replace(/^\/+/, '');
  const page = relativePath.split('/')[0];
  return appPages.some(item => item.id === page) ? page : 'dashboard';
}

export function daysUntilExpiration(date) {
  const [year, month, day] = date.split('-').map(Number);
  const today = new Date();
  const todayUtc = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
  return Math.round((Date.UTC(year, month - 1, day) - todayUtc) / 86_400_000);
}

export const shortDate = value => new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(value));
export const auditDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' });
export const expirationDateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' });
export const productLookupPath = barcode => `/api/products/lookup/${encodeURIComponent(barcode)}`;
