/** Navigates to a hash route (`/listen/abc?tab=ask`). Kept apart from the router so any module can import it. */
export function go(path: string) {
  const hash = `#${path.startsWith('/') ? path : `/${path}`}`;
  if (location.hash === hash) window.dispatchEvent(new HashChangeEvent('hashchange'));
  else location.hash = hash;
}
