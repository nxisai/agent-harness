// @vitest-environment happy-dom
/**
 * Agent Studio’s options: the visitor's "now" and page, the relay's and the policy's
 * headers, starting with a specialist, and the steps reported to the host. Without them, nothing changes.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../src/ui/agent';
import { navigateTo, onVisitorPage, pageHref, setVisitorNow, setVisitorPage, visitorNow, wallClock } from '../src/harness/visitor';
import { queryRange, rangeFor } from '../src/harness/when';
import { todayLine } from '../src/harness/tools/bridge';
import { buildEnvelope } from '../src/handoff/envelope';
import { HandoffController } from '../src/handoff/controller';

afterEach(() => {
  setVisitorNow(null);
  setVisitorPage(null);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
  localStorage.clear();
});

const day = (ms: number) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

describe('the visitor’s clock', () => {
  it('with "now" set to a Saturday in 2027, "this weekend" searches that weekend', () => {
    expect(setVisitorNow('2027-06-05T19:30:00-06:00')).toBe(true);
    const range = rangeFor('this weekend')!;
    expect(day(range.from)).toBe('2027-06-05');
    expect(day(range.to)).toBe('2027-06-06');
    // Through the query tool's own arguments, as the model sends them.
    const q = queryRange({ when: 'this weekend' })!;
    expect(day(q.from)).toBe('2027-06-05');
    expect(todayLine()).toBe('Saturday, 2027-06-05');
  });

  it('reads the date and time as the visitor’s wall clock, and keeps running', () => {
    const real = Date.now();
    setVisitorNow('2027-06-05T23:50:00+09:00', real);
    const now = visitorNow();
    expect([now.getFullYear(), now.getMonth() + 1, now.getDate(), now.getHours(), now.getMinutes()]).toEqual([2027, 6, 5, 23, 50]);
    expect(wallClock('next Saturday')).toBeNull();
    expect(setVisitorNow('soon')).toBe(false);
  });

  it('is the real clock when unset', () => {
    setVisitorNow(null);
    expect(Math.abs(visitorNow().getTime() - Date.now())).toBeLessThan(50);
    expect(day(rangeFor('today')!.from)).toBe(day(Date.now()));
  });
});

describe('the visitor’s page', () => {
  it('with the page set to /events/, a handoff names that page, and links resolve against it', () => {
    expect(setVisitorPage('https://wrenfield.example/events/')).toBe(true);
    expect(pageHref()).toBe('https://wrenfield.example/events/');
    const envelope = buildEnvelope({ target: 'support', reason: 'r', summary: 's', conversationId: 'c' });
    expect(envelope.page).toEqual({ url: 'https://wrenfield.example/events/', title: '' });
  });

  it('leaving moves the set page, not the browser, and tells who is listening; another site opens a tab', () => {
    setVisitorPage('https://wrenfield.example/events/');
    const heard: string[] = [];
    const off = onVisitorPage((u) => heard.push(u));
    const assign = vi.fn();
    vi.stubGlobal('location', { ...location, assign, href: location.href });
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);
    navigateTo('/help/');
    expect(pageHref()).toBe('https://wrenfield.example/help/');
    expect(heard).toEqual(['https://wrenfield.example/help/']);
    navigateTo('https://elsewhere.example/');
    expect(open).toHaveBeenCalledWith('https://elsewhere.example/', '_blank', 'noopener,noreferrer');
    expect(pageHref()).toBe('https://wrenfield.example/help/');
    expect(assign).not.toHaveBeenCalled();
    off();
  });

  it('refuses a page that isn’t an http(s) URL, and is the real page when unset', () => {
    expect(setVisitorPage('javascript:alert(1)')).toBe(false);
    expect(setVisitorPage('/events/')).toBe(false);
    setVisitorPage(null);
    expect(pageHref()).toBe(location.href);
  });
});

describe('the relay’s headers', () => {
  it('go with the target list, the agent cards and every A2A call', async () => {
    const seen: Record<string, string | null>[] = [];
    const fetchImpl = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const h = new Headers(init?.headers);
      seen.push({ url: String(url), studio: h.get('Nxis-Studio-Session'), accept: h.get('Accept') });
      return Response.json(String(url).endsWith('/agents') ? { agents: [] } : { targets: [{ name: 'support', kind: 'agent', label: 'Help', transcript: false, available: true }] });
    });
    const c = new HandoffController({ relay: 'https://edge.example/v1/s/w/handoff', targets: { support: { kind: 'agent', label: 'Help' } }, headers: { 'Nxis-Studio-Session': 'tok' }, fetchImpl: fetchImpl as unknown as typeof fetch, storage: null });
    const targets = await c.targets();
    expect(targets.map((t) => t.name)).toEqual(['support']);
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((s) => s.studio === 'tok')).toBe(true);
    // Its own headers still win where it sets one.
    expect(seen.every((s) => s.accept === 'application/json')).toBe(true);
    expect(c.config.headers).toEqual({ 'Nxis-Studio-Session': 'tok' });
  });
});

const stub = (text = 'Hello from the assistant.') => ({
  name: 'Studio',
  local: false,
  ready: true,
  loading: false,
  complete: vi.fn(async () => ({ text })),
});

describe('the element', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}')));
  });

  it('applies now and page-url on connect, and clears them when it goes', () => {
    const el = document.createElement('nxis-agent') as any;
    el.setAttribute('contained', '');
    el.setAttribute('now', '2027-06-05T19:30:00-06:00');
    el.setAttribute('page-url', 'https://wrenfield.example/events/');
    document.body.appendChild(el);
    expect(todayLine()).toBe('Saturday, 2027-06-05');
    expect(pageHref()).toBe('https://wrenfield.example/events/');
    el.pageUrl = 'https://wrenfield.example/help/';
    expect(pageHref()).toBe('https://wrenfield.example/help/');
    el.remove();
    expect(pageHref()).toBe(location.href);
    expect(Math.abs(visitorNow().getTime() - Date.now())).toBeLessThan(50);
  });

  it('changes nothing for a normal page: no clock, no page, no steps', () => {
    const el = document.createElement('nxis-agent') as any;
    el.setAttribute('contained', '');
    const steps: unknown[] = [];
    document.addEventListener('nxis-step', (e) => steps.push((e as CustomEvent).detail));
    document.body.appendChild(el);
    expect(pageHref()).toBe(location.href);
    expect(steps).toEqual([]);
  });

  it('merges its request headers into the relay’s', () => {
    const el = document.createElement('nxis-agent') as any;
    el.setAttribute('contained', '');
    document.body.appendChild(el);
    el.handoff = { relay: 'https://edge.example/v1/s/w/handoff' };
    el.requestHeaders = { 'Nxis-Studio-Session': 'tok' };
    expect(el.handoff.headers).toEqual({ 'Nxis-Studio-Session': 'tok' });
    el.requestHeaders = null;
    expect(el.startWith).toBe('');
    el.startWith = 'support';
    expect(el.getAttribute('start-with')).toBe('support');
  });

  it('reports the page moving as a step, with report-steps', () => {
    const el = document.createElement('nxis-agent') as any;
    el.setAttribute('contained', '');
    el.setAttribute('report-steps', '');
    el.setAttribute('page-url', 'https://wrenfield.example/events/');
    const steps: any[] = [];
    el.addEventListener('nxis-step', (e: Event) => steps.push((e as CustomEvent).detail));
    document.body.appendChild(el);
    navigateTo('/events/field-days/');
    expect(steps).toEqual([expect.objectContaining({ kind: 'navigate', url: 'https://wrenfield.example/events/field-days/' })]);
  });

  it('starts a new conversation with the named specialist: the first message goes to it', async () => {
    const el = document.createElement('nxis-agent') as any;
    el.setAttribute('contained', '');
    el.setAttribute('allow-input', '');
    el.setAttribute('start-with', 'support');
    el.modelProvider = stub();
    document.body.appendChild(el);
    const started = vi.fn(async () => ({}));
    el.handoff = { relay: 'https://edge.example/v1/s/w/handoff' };
    const controller = (el as any)._handoff as HandoffController;
    vi.spyOn(controller, 'targets').mockResolvedValue([{ name: 'support', kind: 'agent', label: 'Help', available: true, transcript: false }] as any);
    vi.spyOn(controller, 'start').mockImplementation(started as any);
    el.open?.();
    const input = el.shadowRoot.querySelector('textarea') as HTMLTextAreaElement;
    input.value = 'How does the refund policy work?';
    await (el as any)._onSend();
    expect(started).toHaveBeenCalledTimes(1);
    const [conversationId, target, envelope] = (started.mock.calls[0] as unknown) as [string, string, any];
    expect(conversationId).toBeTruthy();
    expect(target).toBe('support');
    expect(envelope.summary).toBe('How does the refund policy work?');
    expect(el.modelProvider.complete).not.toHaveBeenCalled();
  });

  it('ask() sends as the visitor, through the same path as the input', async () => {
    const el = document.createElement('nxis-agent') as any;
    el.setAttribute('contained', '');
    el.setAttribute('auto-open', '');
    el.setAttribute('allow-input', '');
    el.modelProvider = { ...stub('Answered.'), load: vi.fn(async () => {}) };
    document.body.appendChild(el);
    await el.ask('What is on this weekend?');
    // The visitor's message in the thread, and an answer after it, as from the input.
    await vi.waitFor(() => expect(el.shadowRoot.querySelectorAll('.thread .msg').length).toBeGreaterThanOrEqual(2));
    expect(el.shadowRoot.querySelector('.thread .msg')!.textContent).toContain('What is on this weekend?');
    // A preview that takes no messages takes none from ask() either.
    const off = document.createElement('nxis-agent') as any;
    off.setAttribute('contained', '');
    off.modelProvider = stub();
    document.body.appendChild(off);
    await off.ask('hello');
    expect(off.shadowRoot.querySelectorAll('.thread .msg').length).toBe(0);
  });
});
