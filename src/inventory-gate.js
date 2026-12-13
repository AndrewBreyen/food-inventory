import { createElement } from 'react';

export function InventoryGate({ ready, error, onRetry, loading, children }) {
  if (ready) return children;
  if (!error) return loading;

  return createElement('div', { className: 'inventory-loading', role: 'status', 'aria-live': 'polite' },
    createElement('div', null,
      error,
      createElement('button', { type: 'button', className: 'button button-light', onClick: onRetry }, 'Try again'),
    ),
  );
}
