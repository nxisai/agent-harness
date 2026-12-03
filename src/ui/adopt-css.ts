/**
 * Styles that apply under a strict Content Security Policy.
 *
 * A page whose `style-src` has no `'unsafe-inline'` blocks every `<style>` element and `style="…"` attribute the
 * chat would add, but not a constructable stylesheet: `new CSSStyleSheet()`, filled with `replaceSync` and adopted
 * by a shadow root (`adoptedStyleSheets`) or, for what is drawn in the page's own DOM, by the document. So each
 * module's CSS is one such sheet per document, made the first time it is needed and shared by every root that
 * adopts it.
 *
 * Where a browser has no constructable stylesheets (before Chrome 73, Firefox 101 and Safari 16.4, or a test DOM
 * without them), the CSS goes in a `<style data-<key>>` element as before: such a browser enforces no policy the
 * harness could meet anyway.
 *
 * @module
 */

/** Each document's sheets, by key: one per module's CSS. */
const sheets = new WeakMap<Document, Map<string, CSSStyleSheet>>();
/** The CSS each sheet was made from, for {@link adoptedCss}. */
const sources = new WeakMap<CSSStyleSheet, string>();

type StyleRoot = ShadowRoot | Document;

/** The sheet for `key` in `doc`, made from `css` the first time; null where sheets can't be constructed. */
function sheetFor(doc: Document, key: string, css: string): CSSStyleSheet | null {
  let byKey = sheets.get(doc);
  const kept = byKey?.get(key);
  if (kept) return kept;
  const Sheet = doc.defaultView?.CSSStyleSheet as (typeof CSSStyleSheet) | undefined;
  if (!Sheet || typeof Sheet.prototype?.replaceSync !== 'function') return null;
  let sheet: CSSStyleSheet;
  try {
    sheet = new Sheet();
    sheet.replaceSync(css);
  } catch {
    return null;
  }
  sources.set(sheet, css);
  if (!byKey) sheets.set(doc, (byKey = new Map()));
  byKey.set(key, sheet);
  return sheet;
}

/**
 * Apply `css` to `root` once, as the module's shared constructable stylesheet.
 *
 * Sheets go after those `root` already adopted, so a module's CSS comes after the element's own, as the
 * `<style>` elements it replaces did.
 *
 * @param root - A shadow root, or the document for what is drawn in the page's own DOM.
 * @param key - The module's name for its CSS (`md`, `ev`, …); also the `<style>` fallback's `data-` attribute.
 * @param css - The CSS. The same key always brings the same CSS.
 */
export function adoptCss(root: StyleRoot, key: string, css: string): void {
  const doc = root.nodeType === 9 ? (root as Document) : root.ownerDocument!;
  const sheet = 'adoptedStyleSheets' in root ? sheetFor(doc, key, css) : null;
  if (sheet) {
    const now = root.adoptedStyleSheets;
    if (!now.includes(sheet)) root.adoptedStyleSheets = [...now, sheet];
    return;
  }
  const into = root.nodeType === 9 ? doc.head : root;
  if (into.querySelector(`style[data-${key}]`)) return;
  const style = doc.createElement('style');
  style.setAttribute(`data-${key}`, '');
  style.textContent = css;
  into.append(style);
}

/** Apply `css` to the root `el` is drawn in: its shadow root, or the document. */
export function adoptCssFor(el: Node, key: string, css: string): void {
  const root = el.getRootNode();
  adoptCss(root instanceof ShadowRoot ? root : (el.ownerDocument ?? (root as Document)), key, css);
}

/** Every stylesheet `root` has from {@link adoptCss}, as CSS text, adopted or in `<style>` fallbacks. */
export function adoptedCss(root: StyleRoot): string {
  const adopted = ('adoptedStyleSheets' in root ? root.adoptedStyleSheets : []).map((s) => sources.get(s) ?? '');
  const into = root.nodeType === 9 ? (root as Document).head : root;
  const inline = [...into.querySelectorAll('style')].map((s) => s.textContent ?? '');
  return [...adopted, ...inline].join('\n');
}
