import { createElement } from 'react';

export function InventoryGate({ ready, error, onRetry, children }) {
  if (ready) return children;

  return createElement('main', { className: 'auth-loading', 'aria-live': 'polite' },
    createElement('div', null,
      error || 'Opening your inventory…',
      error && createElement('button', { type: 'button', className: 'button button-light', onClick: onRetry }, 'Try again'),
    ),
  );
}
