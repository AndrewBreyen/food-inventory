// A bare function passed to a React state setter runs at once as an updater.
// Keep the undo action in a box, so it runs only when the Undo button is tapped.
export function undoEntry(action) {
  return action ? { run: action } : null;
}
