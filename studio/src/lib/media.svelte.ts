/** Viewport class: `media.phone` below 760 px, `media.desktop` at 1024 px and up. */

const phoneQ = typeof matchMedia === 'function' ? matchMedia('(max-width: 759px)') : null;
const desktopQ = typeof matchMedia === 'function' ? matchMedia('(min-width: 1024px)') : null;

export const media = $state({ phone: phoneQ?.matches ?? false, desktop: desktopQ?.matches ?? true });

phoneQ?.addEventListener('change', (e) => (media.phone = e.matches));
desktopQ?.addEventListener('change', (e) => (media.desktop = e.matches));
