// The runtime settings, read once per page load. The entry module starts the
// request, so it runs while the app renders its first screen, and both sign-in
// gates wait on the same request.
export function fetchRuntimeConfig() {
  return Promise.resolve()
    .then(() => fetch(`${import.meta.env.BASE_URL}runtime-config.json`))
    .then(response => response.ok ? response.json() : null)
    .catch(() => null);
}
