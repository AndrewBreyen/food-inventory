import { useEffect, useRef } from 'react';

const focusableSelector = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

// Moves focus into the mobile drawer on open, keeps Tab inside, and returns focus on close.
export function useMenuFocus(menuOpen) {
  const menu = useRef(null);
  const button = useRef(null);
  const wasOpen = useRef(false);
  useEffect(() => {
    if (!menuOpen) {
      if (wasOpen.current) {
        wasOpen.current = false;
        button.current?.focus?.();
      }
      return;
    }
    wasOpen.current = true;
    const drawer = menu.current;
    if (!drawer) return;
    const focusable = () => [...drawer.querySelectorAll(focusableSelector)];
    (focusable()[0] || drawer).focus?.();
    const keepFocusInside = event => {
      if (event.key !== 'Tab') return;
      const items = focusable();
      if (!items.length) {
        event.preventDefault();
        drawer.focus?.();
        return;
      }
      const active = document.activeElement;
      const outside = !drawer.contains(active);
      if (event.shiftKey && (outside || active === items[0])) {
        event.preventDefault();
        items.at(-1).focus();
      } else if (!event.shiftKey && (outside || active === items.at(-1))) {
        event.preventDefault();
        items[0].focus();
      }
    };
    document.addEventListener('keydown', keepFocusInside);
    return () => document.removeEventListener('keydown', keepFocusInside);
  }, [menuOpen]);
  return { menu, button };
}
