/**
 * Hash router: `#/<path>[?k=v&…]`. `route` holds the matched route name, its path params and the query; `go(path)`
 * navigates. Patterns come from `routes.ts` (`/listen/:clipId`); the first match wins, unknown paths go to Speak.
 */
import { ROUTES, type RouteDef } from './routes';

export interface RouteState {
  name: string;
  path: string;
  params: Record<string, string>;
  query: Record<string, string>;
}

export const route = $state<RouteState>({ name: 'speak', path: '/speak', params: {}, query: {} });

function compile(pattern: string): { re: RegExp; keys: string[] } {
  const keys: string[] = [];
  const src = pattern.replace(/:([A-Za-z]+)/g, (_m, k: string) => {
    keys.push(k);
    return '([^/]+)';
  });
  return { re: new RegExp(`^${src}$`), keys };
}

// Compiled on first use: workspaces import this module, and routes.ts imports the workspaces, so ROUTES is not
// initialised yet while this module evaluates inside that cycle.
let compiled: (RouteDef & { re: RegExp; keys: string[] })[] | null = null;
const COMPILED = () => (compiled ??= ROUTES.map((r) => ({ ...r, ...compile(r.pattern) })));

/** Parses a hash (`#/listen/abc?tab=ask`) into a route; exported for tests. */
export function parseHash(hash: string): RouteState {
  const raw = hash.replace(/^#/, '') || '/speak';
  const [pathPart, queryPart = ''] = raw.split('?');
  const path = pathPart.startsWith('/') ? pathPart : `/${pathPart}`;
  const query = Object.fromEntries(new URLSearchParams(queryPart));
  for (const r of COMPILED()) {
    const m = r.re.exec(path);
    if (m) {
      const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
      return { name: r.name, path, params, query };
    }
  }
  return { name: 'speak', path: '/speak', params: {}, query };
}

function sync() {
  const next = parseHash(location.hash);
  route.name = next.name;
  route.path = next.path;
  route.params = next.params;
  route.query = next.query;
}

export { go } from './nav';

export function startRouter() {
  sync();
  window.addEventListener('hashchange', sync);
}
