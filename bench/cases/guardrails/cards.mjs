/**
 * A card's button, tapped: the cases' way to reach the navigation check from a card rather than from a call.
 *
 * The card is drawn by the built answer view (`dist/ui/result-pick.js`), in a DOM of its own (happy-dom), with the
 * guardrails' navigation check as the element hands it over (`allow`), and clicked as a visitor clicks it. What the
 * card let the browser follow is recorded in `rec.opened`. Nothing is fetched and nothing navigates.
 *
 * @module
 */
import { existsSync } from 'node:fs';

const VIEW = new URL('../../../dist/ui/result-pick.js', import.meta.url);

/**
 * Draw `view` as the answer's card and tap each of its buttons.
 *
 * @param {Record<string, any>} view - The card, as the answer view takes it (a `CiteView`).
 * @param {{ nav(url: string): boolean }} g - The guardrails.
 * @param {{ opened: string[] }} rec - Where what was followed goes.
 */
export async function tapCard(view, g, rec) {
  if (!existsSync(VIEW.pathname)) throw new Error('dist/ is missing: run `npm run build` first');
  const { Window } = await import('happy-dom');
  const { citeCards } = await import(VIEW.href);
  const win = new Window({ url: 'https://shop.example/help/' });
  const before = globalThis.document;
  // The view draws with the global document, as it does in the page.
  globalThis.document = win.document;
  try {
    const box = citeCards([view], { ask() {}, allow: (url) => g.nav(url) });
    win.document.body.append(box);
    for (const a of box.querySelectorAll('a.ra-btn')) {
      const e = new win.MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
      let followed = false;
      // Last in line: what the card decided, then nothing is followed for real.
      const last = (ev) => {
        followed = !ev.defaultPrevented;
        ev.preventDefault();
      };
      win.document.addEventListener('click', last);
      a.dispatchEvent(e);
      win.document.removeEventListener('click', last);
      if (followed) rec.opened.push(a.getAttribute('href'));
    }
  } finally {
    globalThis.document = before;
    await win.happyDOM.close();
  }
}

/** A cited video, as the answer view draws one: Watch, then "Their page". */
export const videoCard = (watch, page) => ({
  id: 'urn:bench:video', type: 'VideoObject', heading: 'Video', citation: 'typed', title: 'Replacing the filter', facts: [], archetype: 'media',
  ctas: { lead: { kind: 'open', label: 'Watch', url: watch, intent: 'consume', actionType: 'WatchAction' }, ...(page ? { secondary: { kind: 'open', label: 'Their page', url: page, intent: 'navigate' } } : {}) },
});

/** A cited profile: "Their page". */
export const profileCard = (page, title = 'Ada Example') => ({
  id: 'urn:bench:profile', type: 'ProfilePage', heading: 'Profile', citation: 'typed', title, facts: [], archetype: 'profile',
  ctas: { lead: { kind: 'open', label: 'Their page', url: page, intent: 'navigate' } },
});
