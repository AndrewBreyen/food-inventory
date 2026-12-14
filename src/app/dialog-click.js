// A click on the backdrop of a native dialog targets the dialog element, and so
// does a click on its own padding. Compare the point with the box, so only the
// area outside the dialog closes it.
export function isBackdropClick(event) {
  if (event.target !== event.currentTarget) return false;
  const box = event.currentTarget.getBoundingClientRect();
  return event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom;
}
