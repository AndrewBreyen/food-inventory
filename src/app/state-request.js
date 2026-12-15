// The sign-in screen starts the first inventory request before the app mounts.
// That answer is for the first load only. Every later load asks the server again.
export function nextStateRequest(slot, ask) {
  const early = slot.request;
  slot.request = null;
  return early || ask();
}
