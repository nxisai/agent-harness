/**
 * A form's fields that are not for people: hidden inputs, and honeypots.
 *
 * Many forms carry a field a person never sees, kept off-screen or out of the tab order, which only a bot fills in.
 * A request with it filled is thrown away as spam, so the agent must never show it, offer it to the model, or fill
 * it. Hidden inputs the page sets itself (a token, the event a form is for) are the page's to submit, not anyone's to
 * fill, either.
 *
 * On the form's own page the page says which fields are hidden. Elsewhere only the site's record of the form is at
 * hand, which names the field and gives its label; a field with a honeypot's name and no label of its own is taken
 * for one.
 *
 * @module
 */
import type { JsonSchema, ModelContextToolInfo } from '../../types.js';

/** Names only a honeypot has: no form asks a person for `hp`. */
const HONEYPOT = /^(?:_?hp|_?honey_?pot.*|.*[_-]honey_?pot|_gotcha|bot_?field|b_[a-z0-9]+_[a-z0-9]+|leave_?(?:this_?)?(?:blank|empty)|do_?not_?fill.*|hp[_-].+|.+[_-]hp|trap|nobots?)$/i;
/** Names a honeypot borrows from a real field: honeypots when hidden, or when the form gives them no label. */
const DECOY = /^(?:website|web_?site|url|homepage|home_?page|site_?url)$/i;
/** A label that tells a person to leave the field alone. */
const KEEP_OUT = /leave (?:this )?(?:blank|empty)|do ?n[o']t fill|don['’]t fill|if you are (?:a )?human|bots? only/i;
/** Classes that keep what they're on in the page but out of sight. */
const OUT_OF_SIGHT_CLASS = /(?:^|\s)(?:sr-?only|visually-?hidden|screen-reader-text|screenreader|honeypot|hp|ohnohoney)(?:\s|$)/i;
/** Classes that hide what they're on outright. */
const HIDDEN_CLASS = /(?:^|\s)(?:hidden|hide|d-none)(?:\s|$)/i;

/** What a field's record says about it. */
export interface FieldFacts {
  /** Its label, as the record or schema gives it. */
  description?: string;
  /** The form requires it. */
  valueRequired?: boolean;
}

/** Words as a comparable key: `Web-Site` → `web site`. */
const key = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/**
 * Whether a field's name alone makes it a honeypot.
 *
 * @param name - The field's name.
 */
export const honeypotName = (name: string): boolean => HONEYPOT.test(name);

/** An element of the open page's forms by its field name, or null. */
function findField(name: string): Element | null {
  if (typeof document === 'undefined') return null;
  try {
    return document.querySelector(`form [name="${CSS.escape(name)}"]`);
  } catch {
    return null;
  }
}

/** A length in CSS pixels, or NaN. */
const px = (v: string | null | undefined): number => (v && /px$/.test(v.trim()) ? parseFloat(v) : NaN);

/**
 * Whether one element hides itself, not counting its ancestors.
 *
 * @param plain - Count plain hiding too (`hidden`, `display: none`): what a honeypot's wrapper does, and also what
 * a form does to a step not shown yet. Hiding that keeps a field in the page but out of sight (off-screen, clipped,
 * transparent, `aria-hidden`) always counts.
 */
function hidesItself(el: Element, plain: boolean): boolean {
  if (el.getAttribute('aria-hidden') === 'true') return true;
  if (plain && (el.hasAttribute('hidden') || el.hasAttribute('inert'))) return true;
  const classes = el.getAttribute('class') ?? '';
  if (OUT_OF_SIGHT_CLASS.test(classes) || (plain && HIDDEN_CLASS.test(classes))) return true;
  let style: CSSStyleDeclaration | null = null;
  try {
    style = typeof getComputedStyle === 'function' ? getComputedStyle(el) : null;
  } catch {
    style = null;
  }
  const inline = (el as HTMLElement).style;
  for (const s of [inline, style]) {
    if (!s) continue;
    if (plain && (s.display === 'none' || s.visibility === 'hidden' || s.visibility === 'collapse')) return true;
    if (s.opacity && Number(s.opacity) === 0) return true;
    // Off-screen: placed far outside the page.
    if ((s.position === 'absolute' || s.position === 'fixed') && [s.left, s.top, s.right].some((v) => px(v) <= -100)) return true;
    if (px(s.textIndent) <= -1000) return true;
    // Clipped to nothing, or squeezed to a pixel.
    if (/rect\(\s*0(?:px)?[\s,]+0(?:px)?[\s,]+0(?:px)?[\s,]+0(?:px)?\s*\)/.test(s.clip ?? '') || /inset\(\s*50%/.test(s.clipPath ?? '')) return true;
    if ((px(s.width) <= 1 || px(s.height) <= 1) && (s.overflow === 'hidden' || s.position === 'absolute')) return true;
  }
  return false;
}

/**
 * Whether a form field on the page is out of a person's reach: a hidden input, out of the tab order, or hidden
 * where it is (`aria-hidden`, off-screen, visually hidden, or hidden with its label).
 *
 * @param el - The field.
 * @param decoy - The field has a honeypot's usual name (`website`): hidden anywhere in its form counts.
 */
export function hiddenOnPage(el: Element, decoy = DECOY.test(el.getAttribute('name') ?? '')): boolean {
  if (el instanceof HTMLInputElement && el.type === 'hidden') return true;
  if (el.getAttribute('tabindex') === '-1') return true;
  let depth = 0;
  for (let node: Element | null = el; node && node.tagName !== 'BODY'; node = node.parentElement, depth++) {
    // A whole step of a form can be hidden until it's reached; the field and its own wrapper hiding is the field.
    if (hidesItself(node, decoy || depth <= 1)) return true;
    if (node.tagName === 'FORM') break;
  }
  return false;
}

/**
 * Whether a form field is hidden or a honeypot: never shown, offered to the model or filled.
 *
 * @param name - The field's name.
 * @param facts - What the record or schema says of it.
 * @param onPage - The form is on the open page, so the page can say whether the field is hidden.
 */
export function isHiddenField(name: string, facts: FieldFacts = {}, onPage = false): boolean {
  if (HONEYPOT.test(name)) return true;
  if (facts.description && KEEP_OUT.test(facts.description)) return true;
  const el = onPage ? findField(name) : null;
  if (el) return hiddenOnPage(el);
  if (!DECOY.test(name) || facts.valueRequired) return false;
  // Off its page: a decoy's name with no label of its own is taken for the honeypot it usually is.
  const label = facts.description?.trim() ?? '';
  return !label || key(label) === key(name);
}

/** What is read of a tool downstream: the fields of `ModelContextToolInfo`. */
const TOOL_FIELDS = ['name', 'description', 'inputSchema', 'input_schema', 'parameters', 'schema', 'annotations', 'origin'] as const;

/**
 * A page form's tool without its hidden fields and honeypots, for the model and the card. The tool itself when it
 * has none.
 *
 * Copied field by field, not spread: Chrome's native `getTools()` returns `Tool` objects whose fields are accessors
 * on the prototype. Running the copy reaches the registry's own tool by name.
 *
 * @param tool - A tool that fills one of the page's forms.
 * @param schema - Its schema, as read by `toolSchema`.
 */
export function withoutHiddenFields(tool: ModelContextToolInfo, schema: JsonSchema): ModelContextToolInfo {
  const props = schema.properties;
  if (!props) return tool;
  const required = new Set(schema.required ?? []);
  const hidden = Object.keys(props).filter((name) => {
    const prop = props[name] ?? {};
    // A choice between forms is the agent's own field, never one of the page's.
    if (Array.isArray(prop.enum)) return false;
    const description = typeof prop.description === 'string' ? prop.description : undefined;
    return isHiddenField(name, { description, valueRequired: required.has(name) }, true);
  });
  if (!hidden.length) return tool;
  const inputSchema: JsonSchema = {
    ...schema,
    properties: Object.fromEntries(Object.entries(props).filter(([name]) => !hidden.includes(name))),
    ...(schema.required ? { required: schema.required.filter((name) => !hidden.includes(name)) } : {}),
  };
  const copy = Object.fromEntries(TOOL_FIELDS.map((k) => [k, tool[k]])) as unknown as ModelContextToolInfo;
  return { ...copy, inputSchema, input_schema: undefined, parameters: undefined, schema: undefined };
}
