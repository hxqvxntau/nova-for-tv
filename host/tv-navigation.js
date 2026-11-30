// Spatial navigation for a TV remote (D-pad). Arrow keys move focus to the
// nearest focusable element in that direction; OK (Enter) activates it.
// Components that already handle arrows themselves (menus, sliders, inputs
// moving a caret) keep working because we skip defaultPrevented events.

const FOCUSABLE = [
  'a[href]', 'button:not([disabled])', 'input:not([disabled]):not([type="hidden"])', 'select:not([disabled])',
  'textarea:not([disabled])', '[tabindex]:not([tabindex="-1"])', '[role="button"]', '[role="tab"]',
  '[role="option"]', '[role="menuitem"]', '[role="menuitemcheckbox"]', '[role="menuitemradio"]', '[role="switch"]',
  '[role="checkbox"]', '[role="radio"]', '[role="link"]', '[contenteditable="true"]', '.remote-slot',
].join(',');

const DIRECTIONS = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right' };

function visible(element) {
  if (!(element instanceof HTMLElement)) return false;
  if (element.closest('[inert],[aria-hidden="true"]')) return false;
  const rect = element.getBoundingClientRect();
  if (rect.width < 2 || rect.height < 2) return false;
  if (rect.bottom < 0 || rect.top > innerHeight * 3 || rect.right < 0 || rect.left > innerWidth) {
    // Horizontally scrolled shelves: allow elements in scrollable rows.
    if (rect.left > innerWidth && !element.closest('[class*="shelf"],[class*="row"],[class*="scroller"]')) return false;
  }
  const style = getComputedStyle(element);
  return style.visibility !== 'hidden' && style.display !== 'none' && Number(style.opacity) > 0.05 && style.pointerEvents !== 'none';
}

/** Restrict navigation to the top-most open layer (dialog, menu, search). */
function scope() {
  const layers = [...document.querySelectorAll('[role="dialog"],[aria-modal="true"],[role="menu"],[role="listbox"]')]
    .filter(layer => visible(layer) || layer.getBoundingClientRect().width > 0);
  return layers.at(-1) || document.body;
}

// Duplicate targets inside a movie card: the title opens the same page as the
// poster, and the poster's bookmark is a hover control. One stop per card.
const SKIP = '.movie-card .movie-title, .poster-wrap .poster-save';

function candidates(root) {
  return [...root.querySelectorAll(FOCUSABLE)].filter(element => visible(element) && (element.matches('.remote-slot') || !element.closest('.remote-slot')) && !element.matches(SKIP));
}

function center(rect) { return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }; }

function best(from, direction, elements) {
  const origin = from.getBoundingClientRect();
  const a = center(origin);
  let winner = null, score = Infinity;
  for (const element of elements) {
    if (element === from || element.contains(from) || from.contains(element)) continue;
    const rect = element.getBoundingClientRect();
    const b = center(rect);
    let primary, secondary;
    // Cross-axis gap between the two boxes (0 when they overlap) and a small
    // reading-order bias toward the start edge of the origin.
    const gapX = Math.max(0, rect.left - origin.right, origin.left - rect.right);
    const gapY = Math.max(0, rect.top - origin.bottom, origin.top - rect.bottom);
    let bias;
    if (direction === 'right') { if (rect.left < origin.right - 4 && b.x <= a.x + 4) continue; primary = Math.max(0, rect.left - origin.right); secondary = gapY; bias = Math.abs(b.y - a.y); }
    if (direction === 'left') { if (rect.right > origin.left + 4 && b.x >= a.x - 4) continue; primary = Math.max(0, origin.left - rect.right); secondary = gapY; bias = Math.abs(b.y - a.y); }
    if (direction === 'down') { if (rect.top < origin.bottom - 4 && b.y <= a.y + 4) continue; primary = Math.max(0, rect.top - origin.bottom); secondary = gapX; bias = Math.abs(rect.left - origin.left); }
    if (direction === 'up') { if (rect.bottom > origin.top + 4 && b.y >= a.y - 4) continue; primary = Math.max(0, origin.top - rect.bottom); secondary = gapX; bias = Math.abs(rect.left - origin.left); }
    const value = primary + secondary * 2.5 + bias * 0.05;
    if (value < score) { score = value; winner = element; }
  }
  return winner;
}

function focusElement(element) {
  if (element.tabIndex < 0 && !element.hasAttribute('tabindex')) element.setAttribute('tabindex', '-1');
  element.focus({ preventScroll: true });
  // Keep the whole card (poster + title) on screen: center it vertically.
  const card = element.closest('.movie-card') || element;
  const rect = card.getBoundingClientRect();
  const fits = rect.top >= 120 && rect.bottom <= innerHeight - 20;
  card.scrollIntoView({ block: fits ? 'nearest' : 'center', inline: 'nearest', behavior: 'smooth' });
}

function typing(element) {
  if (!element) return false;
  if (element.isContentEditable) return true;
  if (element.tagName === 'TEXTAREA') return true;
  if (element.tagName === 'INPUT') return !['checkbox', 'radio', 'button', 'submit', 'range', 'color'].includes(element.type);
  return false;
}

/** Focus the video window (after leaving fullscreen) so OK goes back to it. */
export function focusPlayerSlot() {
  const slot = document.querySelector('.remote-slot');
  if (!slot) return false;
  if (!slot.hasAttribute('tabindex')) slot.setAttribute('tabindex', '-1');
  slot.focus({ preventScroll: true });
  return true;
}

export function installTvNavigation() {
  document.documentElement.dataset.tv = 'true';
  const style = document.createElement('style');
  style.textContent = `
    html[data-tv] :focus-visible, html[data-tv] [data-tv-focus] { outline: 3px solid #ffb02e !important; outline-offset: 3px !important; border-radius: 10px; }
    html[data-tv] { cursor: none; }
    html[data-tv] .remote-slot:focus { outline: 5px solid #ffb02e !important; outline-offset: 6px !important; border-radius: 18px; }
    html[data-tv] .poster-button:focus { outline: none !important; }
    html[data-tv] .poster-wrap:has(> .poster-button:focus) { outline: 4px solid #ffb02e; outline-offset: 4px; transform: scale(1.04); transition: transform .15s ease; z-index: 1; }
    html[data-tv] .movie-card:has(.poster-button:focus) .movie-title { color: #ffb02e; }
    .nova-tv-toast { position: fixed; left: 50%; bottom: 48px; transform: translateX(-50%); z-index: 2147483647; padding: 14px 22px; border-radius: 14px; background: rgba(20,20,24,.92); color: #f3f1ed; font: 500 18px/1.3 system-ui, sans-serif; box-shadow: 0 10px 30px rgba(0,0,0,.4); }
  `;
  document.head.appendChild(style);

  window.addEventListener('keydown', event => {
    const direction = DIRECTIONS[event.key];
    if (!direction || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
    const current = document.activeElement && document.activeElement !== document.body ? document.activeElement : null;
    if (current && typing(current)) {
      // Leave the text field only from its edges, or vertically.
      const atStart = current.selectionStart === 0 && current.selectionEnd === 0;
      const atEnd = current.selectionStart === (current.value || '').length;
      if ((direction === 'left' && !atStart) || (direction === 'right' && !atEnd)) return;
    }
    if (current?.matches?.('input[type="range"]') && (direction === 'left' || direction === 'right')) return;
    const elements = candidates(scope());
    if (!elements.length) return;
    let next;
    if (!current || !elements.includes(current) && !scope().contains(current)) {
      next = elements.find(element => element.getBoundingClientRect().top >= 0) || elements[0];
    } else {
      next = best(current, direction, elements);
    }
    if (next) {
      event.preventDefault();
      focusElement(next);
    }
  }, false); // bubble phase: component handlers run first

  // OK on elements that are clickable but not natively activatable by Enter.
  window.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || event.defaultPrevented) return;
    const element = document.activeElement;
    if (!(element instanceof HTMLElement) || element === document.body || typing(element)) return;
    if (element.matches('button,a[href],input,select,summary')) return;
    event.preventDefault();
    // OK on the video window returns to fullscreen playback.
    if (element.matches('.remote-slot')) { window.kadr?.window('fullscreen'); return; }
    element.click();
  });

  // Focus something on start so the remote works immediately.
  const firstFocus = () => {
    if (document.activeElement && document.activeElement !== document.body) return;
    const elements = candidates(document.body);
    const target = elements.find(element => element.closest('main') && element.getBoundingClientRect().top > 60) || elements[0];
    if (target) focusElement(target);
  };
  let attempts = 0;
  const timer = setInterval(() => { firstFocus(); if (++attempts > 20 || (document.activeElement && document.activeElement !== document.body)) clearInterval(timer); }, 700);
}
