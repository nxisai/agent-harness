// @vitest-environment happy-dom
/**
 * The action card as drawn. A handoff to a person that knows nothing yet has no "What they'll see" disclosure, and
 * must not draw the word "null" in its place.
 */
import { describe, expect, it } from 'vitest';
import { actionCard, type ActionField, type ActionHandlers, type ActionItem } from '../src/ui/action-card';

const handlers: ActionHandlers = { continue() {}, change() {}, send() {}, decline() {} };

function handoff(fields: ActionField[]): ActionItem {
  return {
    kind: 'action',
    id: 'j1',
    tool: 'talk_to_a_person',
    variant: 'handoff-person',
    noun: 'message',
    identity: { name: 'The team' },
    fields,
    stage: 'collect',
    sentence: "I'll pass this to the team so you don't have to repeat yourself.",
    sendLabel: 'Send to the team',
  };
}

const field = (name: string, group: ActionField['group'], value = ''): ActionField => ({
  name,
  label: name[0].toUpperCase() + name.slice(1),
  value,
  kind: 'text',
  required: group === 'needed',
  group,
});

describe('a handoff card', () => {
  it('draws no "null" when nothing is known yet', () => {
    const el = actionCard(handoff([field('why', 'needed'), field('email', 'needed')]), handlers, () => {});
    expect(el.textContent).not.toContain('null');
    expect(el.querySelector('.ac-disclosure')).toBeNull();
    expect(el.textContent).toContain('So they can reply');
  });

  it('still shows what they will see when something is known', () => {
    const el = actionCard(handoff([field('summary', 'known', 'Leak under the kitchen sink'), field('email', 'needed')]), handlers, () => {});
    expect(el.querySelector('.ac-disclosure')).not.toBeNull();
    expect(el.textContent).not.toContain('null');
  });
});
