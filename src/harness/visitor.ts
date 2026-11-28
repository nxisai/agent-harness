/**
 * The visitor's clock and page, as a host can set them: Agent Studio's "now" and "page" options.
 * Unset, they are the real clock and the real page, and nothing changes.
 *
 * - **now:** the visitor's local date and time, as RFC 3339 with its offset (`2027-06-05T19:30:00-06:00`). The
 *   harness reads its clock through {@link visitorNow}: date phrases (`when.ts`: "this weekend", "tonight"), the
 *   day the model is told, what is on now, open now. The clock keeps running from the time given. The date and time
 *   are read as the visitor's wall clock, so local calendar arithmetic ("this Saturday") lands on their days
 *   whatever the browser's own time zone.
 * - **page:** the address the chat acts as if it is on. Page tools, page records, a handoff's page and links
 *   resolved against the page read it through {@link pageHref}. Leaving it (an open-page tool, a form on another
 *   page) moves the page instead of the browser, and the host hears of it (`nxis-step`, kind `navigate`).
 *
 * One per page: a host that sets either sets it for every agent on the page. Only a host like Studio, which shows
 * one agent and no site, should.
 */

let offsetMs = 0;
let fixed: string | null = null;
let page: string | null = null;
const listeners = new Set<(url: string) => void>();

/**
 * The visitor's wall clock, as a local Date: `2027-06-05T19:30:00-06:00` gives a Date whose local getters read
 * 2027-06-05 19:30 in the browser's own zone. Null for a value that isn't a date and time.
 */
export function wallClock(iso: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:\d{2})?$/.exec(iso.trim());
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6] ?? 0));
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * Set the visitor's clock, or clear it with null or ''. Returns false, and leaves the clock as it was, for a value
 * that isn't a date and time.
 */
export function setVisitorNow(iso: string | null | undefined, realNow: number = Date.now()): boolean {
  if (!iso) {
    offsetMs = 0;
    fixed = null;
    return true;
  }
  const at = wallClock(iso);
  if (!at) return false;
  offsetMs = at.getTime() - realNow;
  fixed = iso;
  return true;
}

/** The value the clock was set to, or null. */
export const visitorNowSetting = (): string | null => fixed;

/** Now, on the visitor's clock. */
export const visitorNow = (): Date => new Date(Date.now() + offsetMs);

/** Set the page the chat acts as if on (an absolute http(s) URL), or clear it. False for anything else. */
export function setVisitorPage(url: string | null | undefined): boolean {
  if (!url) {
    page = null;
    return true;
  }
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
    page = u.href;
    return true;
  } catch {
    return false;
  }
}

/** The page the chat is on: the one set, else the real one. '' outside a browser. */
export const pageHref = (): string => page ?? (typeof location === 'undefined' ? '' : location.href);

/** Whether the page is set, so leaving it moves the page rather than the browser. */
export const pageIsSet = (): boolean => page !== null;

/** Hear of the set page moving (Studio's host shows it). Returns the unsubscribe. */
export function onVisitorPage(fn: (url: string) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/**
 * Go to `url`: the browser, or, with the page set, the set page, which moves there (same site only; another site's
 * page opens in a new tab, as a visitor's click would).
 */
export function navigateTo(url: string): void {
  if (page === null) {
    location.assign(url);
    return;
  }
  let to: URL;
  try {
    to = new URL(url, page);
  } catch {
    return;
  }
  if (to.origin !== new URL(page).origin) {
    if (typeof window !== 'undefined') window.open(to.href, '_blank', 'noopener,noreferrer');
    return;
  }
  page = to.href;
  for (const fn of listeners) fn(page);
}
