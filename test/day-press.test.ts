// @vitest-environment jsdom
/**
 * Pressing a day on the Booking agent's day and time card, in the element, against a relay that answers as the hosted
 * Booking agent does on a Calendly route: the slots card, then for each day pressed its data (the day, its label, its
 * times), and for Later days the strip itself.
 *
 * - A press sends `pick_day` with that day, and the answer shows that day's times. A second press does the same.
 * - Later days moves the strip a week: the target redraws the DayStrip with `updateComponents`, whose `${/path}`
 *   bindings bind as a new card's do. Left as strings, the renderer refused the update, and the strip kept its old
 *   label and arrows.
 * - A press whose answer never reaches the card (the target's turn ended without one) leaves the card usable once the
 *   target waits on the visitor again, so the next press is still sent.
 */
import './helpers/lit-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deep, deepAll, sleep, until } from './helpers/lit-dom';
import '../src/ui/agent';
import { STEPS_CATALOG } from '../src/a2ui/steps';
import { HANDOFF_EXTENSION, buildEnvelope, type A2AStreamResponse } from '../src/handoff/index';

const ext = (data: Record<string, unknown>) => ({ data, mediaType: 'application/json', metadata: { extension: HANDOFF_EXTENSION } });
const reply = (messageId: string, parts: unknown[] | null): A2AStreamResponse[] => [
  { task: { id: 't1', contextId: 'c1', status: { state: 'TASK_STATE_WORKING' } } },
  {
    statusUpdate: {
      taskId: 't1',
      contextId: 'c1',
      status: { state: 'TASK_STATE_INPUT_REQUIRED', ...(parts ? { message: { messageId, role: 'ROLE_AGENT', parts } } : {}) },
    },
  } as any,
];

const WEEKDAY = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const day = (date: string) => new Date(`${date}T12:00:00Z`);
const dayLabel = (date: string) => `${WEEKDAY[day(date).getUTCDay()]}, Dec ${day(date).getUTCDate()}, appointment times`;
/** A week of the strip from `from`, as the Booking agent lists it. */
const week = (from: string) =>
  Array.from({ length: 7 }, (_, i) => {
    const d = new Date(day(from).getTime() + i * 86_400_000);
    return { value: d.toISOString().slice(0, 10), weekday: WEEKDAY[d.getUTCDay()].slice(0, 3), day: String(d.getUTCDate()) };
  });
/** A day's Calendly times: 9 am and 9:30 am Chicago. */
const times = (date: string) => [
  { value: `${date}T15:00:00.000000Z`, label: '9 am, 30 minutes', open: 1 },
  { value: `${date}T15:30:00.000000Z`, label: '9:30 am, 30 minutes', open: 1 },
];
const strip = (label: string) => ({
  id: 'days',
  component: 'DayStrip',
  label,
  days: '${/booking/days}',
  value: { path: '/booking/date' },
  action: { event: { name: 'pick_day', context: { date: { path: '/booking/date' } } } },
  next: { event: { name: 'later' } },
});

/** The Booking agent's slots card on a Calendly route, on Sunday, Dec 6 with Sunday's times. */
const SLOTS = {
  version: 'v1.0',
  createSurface: {
    surfaceId: 'booking-slots',
    catalogId: STEPS_CATALOG,
    components: [
      { id: 'root', component: 'Card', child: 'body' },
      { id: 'body', component: 'Column', children: ['days', 'windows', 'note', 'hold', 'go_row'] },
      strip('This week'),
      {
        id: 'windows',
        component: 'WindowGrid',
        label: '${/booking/dayLabel}',
        windows: '${/booking/windows}',
        value: { path: '/booking/window' },
        action: { event: { name: 'pick_window', context: { date: { path: '/booking/date' }, window: { path: '/booking/window' } } } },
      },
      { id: 'note', component: 'Text', text: '${/booking/note}', variant: 'caption' },
      { id: 'hold', component: 'HoldCountdown', expiresAt: '${/booking/hold}', action: { event: { name: 'hold_expired' } } },
      { id: 'go_row', component: 'Row', children: ['go'] },
      { id: 'go', component: 'Button', weight: 1, child: 'go_l', variant: 'primary', action: { event: { name: 'continue', context: { label: { path: '/booking/summary' } } } } },
      { id: 'go_l', component: 'Text', text: '${/booking/summary}' },
    ],
    dataModel: {
      booking: {
        date: '2026-12-06',
        dayLabel: dayLabel('2026-12-06'),
        windows: times('2026-12-06'),
        window: '',
        hold: '',
        note: 'Times are Chicago time. Counts are what is left, checked just now.',
        summary: 'Pick a time to continue',
        days: week('2026-12-06'),
      },
    },
  },
};

/** The Booking agent's answer to `pick_day` for `date`: the day's data. */
function dayAnswer(date: string) {
  const set = (path: string, value: unknown) => ({ version: 'v1.0', updateDataModel: { surfaceId: 'booking-slots', path, value } });
  return [
    set('/booking/date', date),
    set('/booking/dayLabel', dayLabel(date)),
    set('/booking/windows', times(date)),
    set('/booking/window', ''),
    set('/booking/hold', ''),
    set('/booking/note', 'Times are Chicago time. Counts are what is left, checked just now.'),
    set('/booking/summary', 'Pick a time to continue'),
  ];
}

function relay(turns: A2AStreamResponse[][]) {
  const posts: { method: string; params: any }[] = [];
  const fetchImpl = vi.fn(async (_u: unknown, init?: RequestInit) => {
    if (!init?.method || init.method === 'GET') return new Response(JSON.stringify({ targets: [{ name: 'booking', kind: 'agent', label: 'Booking Agent', available: true }] }));
    const body = JSON.parse(String(init.body));
    posts.push({ method: body.method, params: body.params });
    const events = turns.shift() ?? [];
    return new Response(events.map((e) => `data: ${JSON.stringify({ jsonrpc: '2.0', id: body.id, result: e })}\n\n`).join(''), {
      headers: { 'content-type': 'text/event-stream', 'Nxis-Handoff-Key': 'k-1' },
    });
  }) as unknown as typeof fetch;
  const days = () =>
    posts
      .filter((p) => p.method === 'SendStreamingMessage')
      .map((p) => p.params.message.parts.find((x: any) => x.data?.handoff === 'action')?.data)
      .filter((a) => a?.name === 'pick_day')
      .map((a) => a.context.date);
  return { fetchImpl, days };
}

describe('pressing a day on the Booking card', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.spyOn(window, 'fetch').mockImplementation(async () => new Response('{}'));
  });
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = '';
  });

  async function handedOff(turns: A2AStreamResponse[][]) {
    const r = relay([reply('m0', [{ text: 'Pick a day and a time.' }, ext({ handoff: 'surface', messages: [SLOTS] })]), ...turns]);
    const el = document.createElement('nxis-agent') as any;
    el.setAttribute('preload', 'none');
    document.body.append(el);
    el.handoff = { relay: '/api/handoff', targets: { booking: { kind: 'agent', label: 'Booking Agent' } }, fetchImpl: r.fetchImpl };
    await el._handoff.start(el._activeId, 'booking', buildEnvelope({ target: 'booking', reason: 'r', summary: 's', conversationId: el._activeId, page: { url: 'https://fixture.example/', title: 'x' } }));
    const root = el.shadowRoot as ShadowRoot;
    await until(() => deepAll(root, 'nxis-step-windowgrid button.opt').length);
    const shown = () => ({
      label: deep(root, 'nxis-step-windowgrid .cap')?.textContent,
      times: deepAll(root, 'nxis-step-windowgrid button.opt').map((b) => b.getAttribute('aria-label')),
      pressed: deepAll(root, 'nxis-step-daystrip button[aria-pressed="true"]').map((b) => b.getAttribute('aria-label')),
    });
    const press = (name: string) => deepAll<HTMLButtonElement>(root, 'nxis-step-daystrip button.opt').find((b) => b.getAttribute('aria-label') === name)!.click();
    return { root, r, shown, press };
  }

  it("shows the day pressed with that day's times, and a second press does too", async () => {
    const { r, shown, press } = await handedOff([reply('m1', [ext({ handoff: 'surface', messages: dayAnswer('2026-12-10') })]), reply('m2', [ext({ handoff: 'surface', messages: dayAnswer('2026-12-11') })])]);
    expect(shown().label).toBe('Sunday, Dec 6, appointment times');

    press('Thu 10');
    await until(() => shown().label === 'Thursday, Dec 10, appointment times');
    expect(r.days()).toEqual(['2026-12-10']);
    expect(shown()).toEqual({ label: 'Thursday, Dec 10, appointment times', times: ['9 am, 30 minutes, 1 open', '9:30 am, 30 minutes, 1 open'], pressed: ['Thu 10'] });

    press('Fri 11');
    await until(() => shown().label === 'Friday, Dec 11, appointment times');
    expect(r.days()).toEqual(['2026-12-10', '2026-12-11']);
    expect(shown().pressed).toEqual(['Fri 11']);
  });

  it('Later days moves the strip to the next week, and a day pressed there shows its times', async () => {
    const warn = vi.spyOn(console, 'warn');
    const { root, r, shown, press } = await handedOff([
      // As the Booking agent pages the strip: the DayStrip redrawn, and the week it lists.
      reply('m1', [ext({ handoff: 'surface', messages: [{ version: 'v1.0', updateComponents: { surfaceId: 'booking-slots', components: [{ ...strip('From Dec 13'), previous: { event: { name: 'earlier' } } }] } }, { version: 'v1.0', updateDataModel: { surfaceId: 'booking-slots', path: '/booking/days', value: week('2026-12-13') } }] })]),
      reply('m2', [ext({ handoff: 'surface', messages: dayAnswer('2026-12-15') })]),
    ]);
    deep<HTMLButtonElement>(root, 'nxis-step-daystrip button[aria-label="Later days"]')!.click();
    await until(() => deep(root, 'nxis-step-daystrip .cap')?.textContent === 'From Dec 13');
    // The strip as the agent redrew it: its own label, Earlier days, and the week it lists.
    expect(deep(root, 'nxis-step-daystrip .cap')?.textContent).toBe('From Dec 13');
    expect(deep(root, 'nxis-step-daystrip button[aria-label="Earlier days"]')).not.toBeNull();
    expect(deepAll(root, 'nxis-step-daystrip button.opt').map((b) => b.getAttribute('aria-label'))[0]).toBe('Sun 13');
    expect(warn.mock.calls.flat().join(' ')).not.toMatch(/could not update the surface/);

    press('Tue 15');
    await until(() => shown().label === 'Tuesday, Dec 15, appointment times');
    expect(r.days()).toEqual(['2026-12-15']);
    expect(shown().pressed).toEqual(['Tue 15']);
  });

  it('a press whose answer never reaches the card leaves it usable once the agent waits on the visitor', async () => {
    const { root, r, shown, press } = await handedOff([reply('m1', null), reply('m2', [ext({ handoff: 'surface', messages: dayAnswer('2026-12-11') })])]);
    press('Thu 10');
    await until(() => r.days().length === 1);
    await sleep(20);
    expect(root.querySelector('.surface')!.hasAttribute('inert')).toBe(false);

    press('Fri 11');
    await until(() => shown().label === 'Friday, Dec 11, appointment times');
    expect(r.days()).toEqual(['2026-12-10', '2026-12-11']);
  });
});
