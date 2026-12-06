/**
 * samePage treats a trailing slash and a trailing index.html as the same page, and nothing else.
 * A record named `/events/a` while the site serves `/events/a/`, so the
 * agent "opened" the page it was on and then could not find the call it carried there.
 */
import { describe, expect, it } from 'vitest';
import { samePage, sameActionPage } from '../src/harness/tools/site-actions';
import type { NxisAction } from '../src/webmcp-contract';
import { savePendingAction, takePendingAction } from '../src/harness/tools/pending-action';

const site = 'https://wrenfield.example';

describe('samePage', () => {
  it('ignores a trailing slash', () => {
    expect(samePage(`${site}/events/side-room`, `${site}/events/side-room/`)).toBe(true);
    expect(samePage(`${site}/events/side-room/`, `${site}/events/side-room`)).toBe(true);
    expect(samePage(`${site}/events/side-room//`, `${site}/events/side-room`)).toBe(true);
  });

  it('reads a trailing index.html or index.htm as its directory', () => {
    expect(samePage(`${site}/docs/index.html`, `${site}/docs/`)).toBe(true);
    expect(samePage(`${site}/docs/index.htm`, `${site}/docs`)).toBe(true);
    expect(samePage(`${site}/index.html`, `${site}/`)).toBe(true);
  });

  it('keeps the root a page of its own', () => {
    expect(samePage(`${site}/`, site)).toBe(true);
    expect(samePage(`${site}/`, `${site}/events`)).toBe(false);
  });

  it('still ignores the query and fragment', () => {
    expect(samePage(`${site}/events/a?utm_source=x`, `${site}/events/a/#passes`)).toBe(true);
  });

  it('still tells different pages, origins and schemes apart', () => {
    expect(samePage(`${site}/events/a`, `${site}/events/ab`)).toBe(false);
    expect(samePage(`${site}/events/a`, `${site}/events/a/b`)).toBe(false);
    expect(samePage(`${site}/events/a`, 'https://other.example/events/a/')).toBe(false);
    expect(samePage(`${site}/events/a`, 'http://wrenfield.example/events/a')).toBe(false);
    expect(samePage(`${site}/docs/index.html`, `${site}/docs/index`)).toBe(false);
  });

  it('is false for a missing URL', () => {
    expect(samePage(undefined, `${site}/`)).toBe(false);
    expect(samePage(`${site}/`, '')).toBe(false);
  });
});

describe('a form whose record has no trailing slash', () => {
  const action = {
    '@type': 'BuyAction',
    '@id': `${site}/events/side-room#pass-form`,
    name: 'pass_form',
    target: { '@type': 'EntryPoint', 'nxis:pageUrl': `${site}/events/side-room` },
  } as unknown as NxisAction;

  it('is on the page the site serves with the slash', () => {
    expect(sameActionPage(action, `${site}/events/side-room/`)).toBe(true);
  });

  it('is taken on arrival after the redirect to the slashed URL', () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    } as unknown as Storage;
    const held = savePendingAction(
      { actionId: action['@id'], pageToolName: 'pass_form', toolName: 'pass_form_anywhere', values: { qty_plus: 1 }, pageUrl: `${site}/events/side-room` },
      { storage },
    );
    expect(held).toBe(true);
    const taken = takePendingAction(`${site}/events/side-room/`, { storage });
    expect(taken?.values).toEqual({ qty_plus: 1 });
  });
});
