// @vitest-environment happy-dom
/**
 * The chat's styles apply under a Content Security Policy without `'unsafe-inline'` for styles: nothing it draws is a
 * `<style>` element or a `style="…"` attribute in markup, which such a policy blocks. Each stylesheet is a
 * constructable one, shared per document, and dynamic values go through CSSOM.
 *
 * Covered: adoptCss makes one sheet per document and key and adopts it once, into a shadow root or the document,
 * after what the root already has, with a `<style>` only where sheets can't be constructed; the element's shadow root
 * holds no `<style>` and adopts the one sheet every element shares, its `:host { all: initial }` reset first; the
 * metrics card's bars get their widths through CSSOM; the step components' `--n` too, with no style attribute in
 * their templates. The browser check (`npm run check:csp`) loads the built chat on a page with the strict policy.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { adoptCss, adoptCssFor, adoptedCss } from '../src/ui/adopt-css';
import '../src/ui/agent';

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = '';
  document.adoptedStyleSheets = [];
});

const shadow = (): ShadowRoot => document.body.appendChild(document.createElement('div')).attachShadow({ mode: 'open' });

describe('adoptCss', () => {
  it('adopts one sheet per document and key, once, after what the root already has', () => {
    const a = shadow();
    const b = shadow();
    const first = new CSSStyleSheet();
    a.adoptedStyleSheets = [first];
    adoptCss(a, 'x', '.x { color: red; }');
    adoptCss(a, 'x', '.x { color: red; }');
    adoptCss(b, 'x', '.x { color: red; }');
    expect(a.adoptedStyleSheets).toHaveLength(2);
    expect(a.adoptedStyleSheets[0]).toBe(first);
    expect(a.adoptedStyleSheets[1]).toBe(b.adoptedStyleSheets[0]);
    expect(a.querySelector('style')).toBeNull();
    expect(adoptedCss(a)).toContain('.x { color: red; }');
  });

  it('adopts into the document for what is drawn in the page’s own DOM', () => {
    const el = document.body.appendChild(document.createElement('p'));
    adoptCssFor(el, 'y', '.y { color: blue; }');
    expect(document.adoptedStyleSheets).toHaveLength(1);
    expect(document.head.querySelector('style')).toBeNull();
    expect(adoptedCss(document)).toContain('.y { color: blue; }');
  });

  it('falls back to a <style data-key> where sheets can’t be constructed, once', () => {
    vi.spyOn(CSSStyleSheet.prototype, 'replaceSync').mockImplementation(() => {
      throw new Error('not here');
    });
    const root = shadow();
    adoptCss(root, 'z', '.z { color: green; }');
    adoptCss(root, 'z', '.z { color: green; }');
    expect(root.querySelectorAll('style[data-z]')).toHaveLength(1);
    expect(root.adoptedStyleSheets).toHaveLength(0);
  });
});

describe('the element', () => {
  const mount = (): any => {
    const el = document.createElement('nxis-agent') as any;
    el.setAttribute('preload', 'none');
    el.setAttribute('discover', 'false');
    vi.spyOn(window, 'fetch').mockImplementation(async () => new Response('{}'));
    document.body.append(el);
    return el;
  };

  it('holds no <style> and no style attribute in its markup, and shares one adopted sheet with every other element', () => {
    const a = mount();
    const b = mount();
    const root = a.shadowRoot as ShadowRoot;
    expect(root.querySelector('style')).toBeNull();
    expect(root.innerHTML).not.toMatch(/\sstyle="/);
    expect(root.adoptedStyleSheets).toHaveLength(1);
    expect(root.adoptedStyleSheets[0]).toBe(b.shadowRoot.adoptedStyleSheets[0]);
    // The reset that keeps the page's styles out is still the first rule.
    expect(adoptedCss(root).trimStart()).toMatch(/^\/\*[^*]*\*\/\s*:host \{\s*all: initial;/);
  });

  it('keeps its sheet when it is moved, without adopting it twice', () => {
    const el = mount();
    document.body.append(document.createElement('section'));
    document.querySelector('section')!.append(el);
    expect(el.shadowRoot.adoptedStyleSheets).toHaveLength(1);
  });

  it('sets the metrics card’s bar widths through CSSOM', () => {
    const el = mount();
    const round = { round: 1, promptTokens: 300, outputTokens: 100, toolCalls: 1, toolResultTokens: 50, results: 3 };
    const card: HTMLElement = el._metricsEl({ kind: 'metrics', rounds: [round] });
    const bars = [...card.querySelectorAll<HTMLElement>('.mx-bar-track > i')];
    expect(bars).toHaveLength(2);
    for (const bar of bars) expect(bar.style.width).toMatch(/^\d+(\.\d)?%$/);
    expect(bars[0].style.width).not.toBe(bars[1].style.width);
  });
});

describe('no style attribute in a template', () => {
  it('src holds none, and no <style> element is made but as the fallback', async () => {
    const { readdirSync, readFileSync, statSync } = await import('node:fs');
    const { join } = await import('node:path');
    const files = (dir: string): string[] =>
      readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? files(join(dir, n)) : n.endsWith('.ts') ? [join(dir, n)] : []));
    const offending: string[] = [];
    for (const f of files(join(__dirname, '../src'))) {
      if (f.endsWith('tailwind.generated.ts')) continue;
      // Code only: the comments that explain the rule name what it forbids.
      const src = readFileSync(f, 'utf8')
        .split('\n')
        .filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l))
        .join('\n');
      // A style attribute in markup or a Lit template, setAttribute('style'), or a <style> element.
      if (/\sstyle=["$]|setAttribute\(\s*['"]style['"]|<style[\s>]/.test(src)) offending.push(f);
      const made = src.match(/createElement\(\s*['"]style['"]\s*\)/g) ?? [];
      if (made.length && !/adopt-css\.ts$|media[\\/]styles\.ts$/.test(f)) offending.push(`${f} (createElement('style'))`);
    }
    expect(offending).toEqual([]);
  });
});
