// @vitest-environment jsdom
/**
 * A Calendly booking's receipt card: its Cancel and Reschedule buttons open Calendly's own pages for that booking.
 * In production both did nothing at all: the card's link check knew only this page's origin, `link-origins` and the
 * relay's, so a calendly.com address was dropped before the guardrails were even asked, and nothing said so.
 *
 * The host here is the element's: the guardrails' navigation check (another site is confirmed first), then
 * `openTarget`, which opens another origin in a new tab.
 */
import './helpers/lit-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { deepAll, sleep } from './helpers/lit-dom';
import { mountSurface, stepsKit } from '../src/a2ui/host';
import { STEPS_CATALOG } from '../src/a2ui/steps';
import { Surfaces, type SurfacesHost } from '../src/ui/surfaces';
import { createGuardrails } from '../src/guardrails/index';
import { openTarget } from '../src/harness/tools/open-target';

const CANCEL = 'https://calendly.com/cancellations/0b6f2a1c-7e3d-4d0a-9b1e-2f6c1a5d8e90';
const RESCHEDULE = 'https://calendly.com/reschedulings/0b6f2a1c-7e3d-4d0a-9b1e-2f6c1a5d8e90';

/** The receipt as the Booking agent draws it for a Calendly booking. */
const receipt = (cancel = CANCEL, reschedule = RESCHEDULE) => ({
  version: 'v1.0',
  createSurface: {
    surfaceId: 'booking-receipt',
    catalogId: STEPS_CATALOG,
    components: [
      {
        id: 'root',
        component: 'ReceiptCard',
        title: "You're booked",
        summary: 'Wed, Dec 9 at 9 am (Chicago time)',
        nextSteps: 'Calendly sent the confirmation to visitor@example.com.',
        actions: [
          { label: 'Reschedule', action: { event: { name: 'nxis.open', context: { url: reschedule, label: 'Reschedule on Calendly' } } } },
          { label: 'Cancel', action: { event: { name: 'nxis.open', context: { url: cancel, label: 'Cancel on Calendly' } } } },
          { label: 'Back to assistant', primary: true, action: { event: { name: 'done' } } },
        ],
      },
    ],
  },
});

afterEach(() => {
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function setup(opts: { answer?: boolean; origins?: string[]; guard?: ReturnType<typeof createGuardrails> | null } = {}) {
  const g = opts.guard === undefined ? createGuardrails({}) : opts.guard;
  const confirm = vi.fn(() => opts.answer ?? true);
  vi.stubGlobal('confirm', confirm);
  const tabs: string[] = [];
  const open = vi.spyOn(window, 'open').mockImplementation(((url: string) => void tabs.push(url)) as never);
  const sent: unknown[] = [];
  const h: SurfacesHost = {
    kit: stepsKit,
    mount: mountSurface,
    act: async (_text, action) => (sent.push(action), true),
    // As the element's `_go`: the guardrails' check, then open it, a new tab for another origin.
    go: (url, name) => {
      if (!g?.nav(url)) return false;
      openTarget(url, name);
      return true;
    },
    origins: () => opts.origins ?? ['https://relay.example'],
    back: () => {},
    live: () => true,
    save: () => {},
  };
  const s = new Surfaces(h);
  const el = document.createElement('div');
  document.body.append(el);
  return { s, el, confirm, open, tabs, sent };
}

async function draw(x: ReturnType<typeof setup>, msg = receipt()) {
  const item: any = { kind: 'remote' };
  expect(x.s.receive([item], item, [msg])).toBe(true);
  x.s.paint(x.el, item);
  await sleep(10);
  const buttons = deepAll<HTMLButtonElement>(x.el, 'nxis-step-receiptcard .acts button');
  expect(buttons.map((b) => b.textContent?.trim())).toEqual(['Reschedule', 'Cancel', 'Back to assistant']);
  return { reschedule: buttons[0], cancel: buttons[1] };
}

const note = (el: HTMLElement) => el.querySelector<HTMLElement>('.surface > .surface-note');

describe('a Calendly receipt card', () => {
  it('Cancel opens the booking’s cancel page in a new tab, once the visitor says yes to another site', async () => {
    const x = setup();
    const { cancel } = await draw(x);
    cancel.click();
    await sleep(10);
    expect(x.confirm).toHaveBeenCalledWith("Open calendly.com? It's another site, not this one.");
    expect(x.tabs).toEqual([CANCEL]);
    expect(x.open).toHaveBeenCalledWith(CANCEL, '_blank', 'noopener,noreferrer');
    expect(note(x.el)).toBeNull();
    // The page's own: nothing goes to the target.
    expect(x.sent).toEqual([]);
  });

  it('Reschedule opens the booking’s reschedule page', async () => {
    const x = setup();
    const { reschedule } = await draw(x);
    reschedule.click();
    await sleep(10);
    expect(x.tabs).toEqual([RESCHEDULE]);
    expect(note(x.el)).toBeNull();
  });

  it('opens without asking when the site lists calendly.com among its link origins', async () => {
    const x = setup({ guard: createGuardrails({ output: { linkOrigins: ['https://calendly.com'] } }) });
    const { cancel } = await draw(x);
    cancel.click();
    await sleep(10);
    expect(x.confirm).not.toHaveBeenCalled();
    expect(x.tabs).toEqual([CANCEL]);
  });

  it('says so in the card, with the address to copy, when the visitor says no to another site', async () => {
    const x = setup({ answer: false });
    const { cancel, reschedule } = await draw(x);
    cancel.click();
    await sleep(10);
    expect(x.tabs).toEqual([]);
    const n = note(x.el)!;
    expect(n.getAttribute('role')).toBe('status');
    expect(n.textContent).toBe(`That link didn't open here. To open it yourself, copy this address: ${CANCEL}`);
    // As text, never a link.
    expect(n.querySelector('a')).toBeNull();
    // A later press that opens clears it; one more that doesn't shows it once, not twice.
    x.confirm.mockReturnValue(true);
    reschedule.click();
    await sleep(10);
    expect(x.tabs).toEqual([RESCHEDULE]);
    expect(note(x.el)).toBeNull();
    x.confirm.mockReturnValue(false);
    cancel.click();
    cancel.click();
    await sleep(10);
    expect(x.el.querySelectorAll('.surface-note')).toHaveLength(1);
  });

  it('says so in the card when the guardrails aren’t there to check it', async () => {
    const x = setup({ guard: null });
    const { cancel } = await draw(x);
    cancel.click();
    await sleep(10);
    expect(x.tabs).toEqual([]);
    expect(note(x.el)!.textContent).toContain(CANCEL);
  });

  it('never opens another site the card names, but says it didn’t open', async () => {
    const x = setup();
    const { cancel, reschedule } = await draw(x, receipt('https://calendly.example.net/cancellations/x', 'http://calendly.com/reschedulings/x'));
    cancel.click();
    await sleep(10);
    expect(x.confirm).not.toHaveBeenCalled();
    expect(x.tabs).toEqual([]);
    expect(note(x.el)!.textContent).toBe("That link didn't open here. To open it yourself, copy this address: https://calendly.example.net/cancellations/x");
    // Not https: no address to copy either.
    reschedule.click();
    await sleep(10);
    expect(x.tabs).toEqual([]);
    expect(note(x.el)!.textContent).toBe("That link didn't open here.");
  });

  it('a `javascript:` address is never opened nor shown', async () => {
    const x = setup();
    const { cancel } = await draw(x, receipt('javascript:alert(1)'));
    cancel.click();
    await sleep(10);
    expect(x.tabs).toEqual([]);
    expect(note(x.el)!.textContent).toBe("That link didn't open here.");
  });
});
