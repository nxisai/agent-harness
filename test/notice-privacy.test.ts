// @vitest-environment happy-dom
/**
 * A new conversation's notice (`notice`), and the footer's privacy link (`privacy-url` / `privacyUrl`).
 *
 * The notice is one line of helper text above the composer until the first message is sent, and again in each new
 * conversation; its link reads "Privacy policy". The footer's link stays for the whole conversation. Both accept an
 * https URL or a path on this site only, and neither is ever sent to the model. A loader checks for both with `in`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../src/ui/agent';
import { NxisAgent, privacyHref } from '../src/ui/agent';
import type { CompletionRequest } from '../src/providers/types';
import type { ModelContextTool } from '../src/types';

/** The page's registry, with one read-only site tool, so a turn reaches the model. */
class Registry extends EventTarget {
  tools: ModelContextTool[] = [
    {
      name: 'nxis_query',
      description: 'Search the site.',
      inputSchema: { type: 'object', properties: {} },
      annotations: { readOnlyHint: true },
      execute: async () => ({ content: [{ type: 'text', text: '[]' }] }),
    } as never,
  ];
  async getTools() {
    return this.tools.map(({ execute: _e, ...info }) => info);
  }
  async registerTool(t: ModelContextTool) {
    this.tools.push(t);
  }
  async executeTool(t: { name: string } | string, input: unknown) {
    const name = typeof t === 'string' ? t : t.name;
    return this.tools.find((x) => x.name === name)!.execute(input as never, undefined as never);
  }
}

const COPY = "You're chatting with an AI assistant. Conversations may be saved.";
const HREF = 'https://wrenfield.example/privacy';

let requests: CompletionRequest[];
const stub = () => ({
  name: 'Stub',
  local: false,
  ready: true,
  loading: false,
  load: vi.fn(async () => {}),
  complete: vi.fn(async (req: CompletionRequest) => {
    requests.push(req);
    return { text: 'Answered.' };
  }),
});

function agent(setup: (el: any) => void = () => {}): any {
  const el = document.createElement('nxis-agent') as any;
  el.setAttribute('contained', '');
  el.setAttribute('auto-open', '');
  el.setAttribute('allow-input', '');
  el.setAttribute('discover', 'false');
  el.modelProvider = stub();
  setup(el);
  document.body.appendChild(el);
  return el;
}

const notice = (el: any) => el.shadowRoot.querySelector('.notice') as HTMLElement;
const footLink = (el: any) => el.shadowRoot.querySelector('.foot .privacy') as HTMLAnchorElement | null;

beforeEach(() => {
  requests = [];
  (document as any).modelContext = new Registry();
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}')));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
  localStorage.clear();
  sessionStorage.clear();
  delete (document as any).modelContext;
});

describe('the notice', () => {
  it('shows in a new conversation, hides after the first message, and returns in a new conversation', async () => {
    const el = agent((e) => (e.notice = { text: COPY, href: HREF }));
    const line = notice(el);
    expect(line.hidden).toBe(false);
    expect(line.textContent).toBe(`${COPY} Privacy policy`);
    const a = line.querySelector('a')!;
    expect(a.getAttribute('href')).toBe(HREF);
    expect(a.target).toBe('_blank');
    expect(a.rel).toBe('noopener noreferrer');
    // Beside the empty state, not instead of it.
    expect(el.shadowRoot.querySelector('.thread .empty')).not.toBeNull();

    await el.ask('What are your hours?');
    await vi.waitFor(() => expect(el.shadowRoot.querySelectorAll('.thread .msg').length).toBeGreaterThanOrEqual(2));
    expect(notice(el).hidden).toBe(true);

    el.newConversation();
    expect(notice(el).hidden).toBe(false);
    expect(notice(el).textContent).toBe(`${COPY} Privacy policy`);
  });

  it('ends after the text with no href, or href: undefined', () => {
    const el = agent((e) => (e.notice = { text: COPY, href: undefined }));
    expect(notice(el).textContent).toBe(COPY);
    expect(notice(el).querySelector('a')).toBeNull();
    el.notice = { text: COPY };
    expect(notice(el).textContent).toBe(COPY);
    el.notice = null;
    expect(notice(el).hidden).toBe(true);
  });

  it('draws its text as text, not markup', () => {
    const el = agent((e) => (e.notice = { text: '<img src=x onerror=alert(1)> Hi' }));
    expect(notice(el).querySelector('img')).toBeNull();
    expect(notice(el).textContent).toBe('<img src=x onerror=alert(1)> Hi');
  });

  it('drops an href that is not https or a path on this site, with one warning each', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const el = agent();
    for (const bad of ['http://wrenfield.example/privacy', 'javascript:alert(1)', '//evil.example/privacy', '/\\evil.example']) {
      warn.mockClear();
      el.notice = { text: COPY, href: bad };
      expect(notice(el).querySelector('a')).toBeNull();
      expect(notice(el).textContent).toBe(COPY);
      expect(el.notice).toEqual({ text: COPY });
      expect(warn).toHaveBeenCalledTimes(1);
    }
    warn.mockClear();
    el.notice = { text: COPY, href: '/privacy' };
    expect(notice(el).querySelector('a')!.getAttribute('href')).toBe('/privacy');
    expect(warn).not.toHaveBeenCalled();
  });
});

describe('the footer', () => {
  it('is unchanged with no privacy URL', () => {
    const el = agent();
    const foot = el.shadowRoot.querySelector('.foot') as HTMLElement;
    expect(foot.textContent!.trim()).toBe('Powered by NxisAI');
    expect(footLink(el)).toBeNull();
  });

  it('reads "Powered by NxisAI · Privacy policy" with one, from the attribute or the property, and keeps it', async () => {
    const el = agent((e) => e.setAttribute('privacy-url', HREF));
    const foot = el.shadowRoot.querySelector('.foot') as HTMLElement;
    const items = [...foot.children].map((n) => n.textContent!.trim());
    expect(items).toEqual(['Powered by NxisAI', '·', 'Privacy policy']);
    expect(foot.querySelector('.sep')!.getAttribute('aria-hidden')).toBe('true');
    const a = footLink(el)!;
    expect(a.getAttribute('href')).toBe(HREF);
    expect(a.target).toBe('_blank');
    expect(a.rel).toBe('noopener noreferrer');
    // It stays once the conversation has started.
    await el.ask('Hello');
    await vi.waitFor(() => expect(el.shadowRoot.querySelectorAll('.thread .msg').length).toBeGreaterThanOrEqual(2));
    expect(footLink(el)).not.toBeNull();

    el.privacyUrl = '/legal/privacy';
    expect(el.getAttribute('privacy-url')).toBe('/legal/privacy');
    expect(footLink(el)!.getAttribute('href')).toBe('/legal/privacy');
    expect(el.shadowRoot.querySelectorAll('.foot .privacy').length).toBe(1);
    el.privacyUrl = null;
    expect(footLink(el)).toBeNull();
    expect(foot.textContent!.trim()).toBe('Powered by NxisAI');
  });

  it('ignores a URL that is not https or a path on this site, with a warning', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const el = agent();
    for (const bad of ['http://wrenfield.example/privacy', 'javascript:alert(1)', '//evil.example/privacy']) {
      warn.mockClear();
      el.privacyUrl = bad;
      expect(footLink(el)).toBeNull();
      expect(warn).toHaveBeenCalledTimes(1);
    }
  });

  it('is in every mode', () => {
    for (const mode of ['window', 'inline', 'fullscreen']) {
      const el = document.createElement('nxis-agent') as any;
      el.setAttribute('contained', '');
      el.setAttribute('mode', mode);
      el.privacyUrl = HREF;
      document.body.appendChild(el);
      expect(footLink(el)?.getAttribute('href')).toBe(HREF);
    }
  });
});

describe('the model', () => {
  it('never receives the notice or the privacy URL', async () => {
    const el = agent((e) => {
      e.notice = { text: COPY, href: HREF };
      e.privacyUrl = '/legal/privacy-policy';
    });
    await el.ask('What are your hours?');
    await vi.waitFor(() => expect(requests.length).toBeGreaterThan(0));
    // Everything the request carries: messages, tools and their descriptions, the system prompt.
    const seen = new WeakSet();
    const sent = JSON.stringify(requests, (_k, v) => {
      if (v && typeof v === 'object') {
        if (seen.has(v)) return undefined;
        seen.add(v);
      }
      return typeof v === 'function' ? undefined : v;
    });
    expect(sent).toContain('What are your hours?');
    expect(sent).not.toContain('chatting with an AI');
    expect(sent).not.toContain(HREF);
    expect(sent).not.toContain('/legal/privacy-policy');
    expect(sent).not.toContain('Privacy policy');
  });
});

describe('feature checks', () => {
  it("finds both with 'in' on an upgraded element, as a loader checks", () => {
    const el = document.createElement('nxis-agent');
    expect(el).toBeInstanceOf(NxisAgent);
    expect('notice' in el).toBe(true);
    expect('privacyUrl' in el).toBe(true);
    // Accessors on the class, not own properties set by someone else.
    expect(Object.prototype.hasOwnProperty.call(el, 'notice')).toBe(false);
    expect(Object.getOwnPropertyDescriptor(NxisAgent.prototype, 'notice')?.set).toBeTypeOf('function');
    expect(Object.getOwnPropertyDescriptor(NxisAgent.prototype, 'privacyUrl')?.set).toBeTypeOf('function');
  });

  it('privacyHref accepts https and origin-relative paths only', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(privacyHref('https://wrenfield.example/p', 'x')).toBe('https://wrenfield.example/p');
    expect(privacyHref('/privacy', 'x')).toBe('/privacy');
    expect(privacyHref(undefined, 'x')).toBeUndefined();
    expect(privacyHref('', 'x')).toBeUndefined();
    for (const bad of ['http://a.example', 'javascript:alert(1)', '//a.example', 'privacy.html', 'data:text/html,x', 'https:///x']) {
      expect(privacyHref(bad, 'x')).toBeUndefined();
    }
  });
});
