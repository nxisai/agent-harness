/**
 * A Lit directive that sets CSS properties on an element through CSSOM.
 *
 * `style=${…}` in a template writes a `style` attribute, and so does Lit's own `styleMap` on its first render: a
 * Content Security Policy without `'unsafe-inline'` for styles blocks both. This one only ever calls
 * `element.style.setProperty`, which no policy blocks. Used as an element binding:
 *
 *   html`<div class="bars" ${cssProps({ '--n': String(of) })}>…</div>`
 *
 * @module
 */
import { noChange, nothing } from 'lit';
import { Directive, directive, PartType, type ElementPart, type PartInfo } from 'lit/directive.js';

class CssPropsDirective extends Directive {
  private set = new Set<string>();

  constructor(part: PartInfo) {
    super(part);
    if (part.type !== PartType.ELEMENT) throw new Error('cssProps is an element binding: <div ${cssProps({…})}>');
  }

  render(_props: Record<string, string | null | undefined>): unknown {
    return nothing;
  }

  override update(part: ElementPart, [props]: [Record<string, string | null | undefined>]): unknown {
    const { style } = part.element as HTMLElement;
    for (const name of this.set) {
      if (props[name] == null) {
        style.removeProperty(name);
        this.set.delete(name);
      }
    }
    for (const [name, value] of Object.entries(props)) {
      if (value == null) continue;
      style.setProperty(name, value);
      this.set.add(name);
    }
    return noChange;
  }
}

/** Set each of `props` (`{ '--n': '3' }`) on the element with `style.setProperty`; a null or missing one is removed. */
export const cssProps = directive(CssPropsDirective);
