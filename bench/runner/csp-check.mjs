#!/usr/bin/env node
// The CDN build on a page with a strict Content Security Policy: no 'unsafe-inline' for styles, no 'unsafe-eval'.
// After `npm run build && npm run build:cdn`:
//
//   npm --prefix bench ci     # once, for Playwright and its Chromium (npx playwright install chromium)
//   npm run check:csp -- [out.png]
//
// Three servers on loopback, each its own origin:
//
//   - the harness: dist-cdn/, as the CDN serves it (CORS, nosniff, CORP);
//   - the MCP server: a stub over Streamable HTTP (the SDK's own server, stateless, JSON responses) with
//     `nxis_list_types`, `nxis_query` and `nxis_get`, each declaring an output schema, so the client validates
//     every result. `nxis_query` answers with two events from the Wrenfield demo (test/fixtures);
//   - the site: the page, sent with
//
//       default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self' <harness>;
//       connect-src 'self' <harness> <mcp>
//
//     its boot script and stylesheet (files, since the policy allows nothing inline), the `.well-known` catalog and
//     the MCP server card pointing at the stub, a stub model proxy at /api/agent (docs/remote-providers.md), and a
//     stub handoff relay at /api/handoff with one agent target, `quote`.
//
// The page loads ui.js from the harness origin and points <nxis-agent> at the stub proxy and relay. Then, in the chat:
//
//   1. "What is on at the venue?": the stub model calls `nxis_query`, the events are drawn as event cards, and the
//      model answers in markdown naming one, so the reply is drawn as markdown with its Sources;
//   2. "Show me a photo of the pavilion.", with `a2ui="a2ui-results"`: a picture on the site's origin, drawn by the
//      A2UI renderer with the harness's own Image (nxis-a2ui-image), which sets its fit through CSSOM where the
//      library's Image would write a style attribute;
//   3. "Can I get a quote for a group?": the stub model calls `transfer_to_agent`, the visitor presses Send, and the
//      target answers with an `answer` part (an answer id, a card and a cite: the Sources list and 👍 and 👎) and a
//      `surface` part (the steps catalog's intake: StepHeader's progress bar, ChoiceChips' segmented control);
//   4. the visitor presses 👍.
//
// The same visit runs again on a page that allows 'unsafe-inline' for styles, and every computed style measured
// must match: the styles apply under the strict policy exactly as they did with inline styles.
//
// It fails on any `securitypolicyviolation` event, a console message about the Content Security Policy, a page error,
// a console error, "falling back to card publicTools" (tools/list failed), a step that never draws, or styles that
// don't apply: computed styles of the launcher, the chat panel, an event card, the markdown, the Sources list, the
// feedback controls, a picture, the steps progress bar and segmented control, and the shadow root's
// `:host { all: initial }` reset (the page's own letter-spacing and color stay out). The metrics card's bar widths
// (debug, on-device only) are covered by test/csp-styles.test.ts. A screenshot of the open chat is written to
// out.png (default: csp-check.png in the working directory).
import { createServer } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const OUT = join(ROOT, 'dist-cdn');
const SHOT = resolve(process.argv[2] ?? 'csp-check.png');
const Q_EVENTS = 'What is on at the venue?';
const Q_QUOTE = 'Can I get a quote for a group?';
const ANSWER =
  'The big one is **Field Days Denver**, a midsummer weekend at Railspur Pavilion:\n\n' +
  '- weekend, single-day and youth passes\n- headlined by Nightjar Assembly\n\nWant me to look up tickets?';
const REMOTE_TEXT = 'Happy to help with a group quote for Field Days Denver. Tell me about the group.';

if (!existsSync(join(OUT, 'meta.json'))) {
  console.error('csp-check: dist-cdn/ is missing. Run `npm run build && npm run build:cdn` first.');
  process.exit(2);
}
const { version } = JSON.parse(readFileSync(join(OUT, 'meta.json'), 'utf8'));
const manifest = JSON.parse(readFileSync(join(OUT, 'harness', version, 'manifest.json'), 'utf8'));
const F = JSON.parse(readFileSync(join(ROOT, 'test/fixtures/wrenfield-records.json'), 'utf8'));
/** A picture the page's img-src allows, so an image drawn is no violation of the site's own making. */
const PIXEL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const EVENTS = [F.page.festival, F.page.conference].map((r) => ({ ...r, ...(r.image ? { image: PIXEL } : {}) }));
/** A picture on the site's own origin (img-src 'self'), drawn as a figure: the A2UI Image component. */
const PHOTO = () => ({
  '@type': 'ImageObject',
  '@id': `${SITE}/photos/railspur#image`,
  name: 'Railspur Pavilion at dusk',
  contentUrl: `${SITE}/photos/railspur.png`,
  url: `${SITE}/photos/railspur/`,
  width: 1,
  height: 1,
});
const Q_PHOTO = 'Show me a photo of the pavilion.';
const STEPS_CATALOG = 'https://nxis.ai/a2ui/catalogs/steps/v1.json';
/** The steps catalog's intake, as a Quote agent sends it: a step header with its progress bar, a segmented control. */
const INTAKE = {
  version: 'v1.0',
  createSurface: {
    surfaceId: 'quote-intake',
    catalogId: STEPS_CATALOG,
    components: [
      { id: 'root', component: 'Card', child: 'body' },
      { id: 'body', component: 'Column', children: ['head', 'size', 'note', 'go'] },
      { id: 'head', component: 'StepHeader', step: 1, of: 3, caption: 'The group', title: 'Field Days Denver' },
      { id: 'size', component: 'ChoiceChips', label: 'Group size', options: '${/sizes}', value: { path: '/form/size' } },
      { id: 'note', component: 'FieldNote', text: 'Groups of ten or more save 15%', tone: 'ok' },
      { id: 'go', component: 'Button', child: 'go_l', variant: 'primary', action: { event: { name: 'continue', context: { form: { path: '/form' } } } } },
      { id: 'go_l', component: 'Text', text: 'Continue' },
    ],
    dataModel: {
      form: { size: '' },
      sizes: [
        { value: '10-20', label: '10 to 20' },
        { value: '20+', label: 'More than 20' },
      ],
    },
  },
};

const listen = (server, host = '127.0.0.1') => new Promise((r) => server.listen(0, host, () => r(server.address().port)));
const read = async (req) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  return body;
};

// ── The harness origin ─────────────────────────────────────────────────────────────────────────────────────────
const harness = createServer((req, res) => {
  const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const file = normalize(join(OUT, path));
  if (!file.startsWith(join(OUT, 'harness')) || !existsSync(file) || !statSync(file).isFile()) {
    res.writeHead(404).end();
    return;
  }
  const type = file.endsWith('.js') ? 'text/javascript; charset=utf-8' : file.endsWith('.json') ? 'application/json' : 'text/plain';
  res.writeHead(200, {
    'Content-Type': type,
    'Access-Control-Allow-Origin': '*',
    'X-Content-Type-Options': 'nosniff',
    'Cross-Origin-Resource-Policy': 'cross-origin',
  });
  res.end(readFileSync(file));
});
const HARNESS = `http://127.0.0.1:${await listen(harness)}`;

// ── The MCP origin ─────────────────────────────────────────────────────────────────────────────────────────────
/** Every result is `{ results, total }`, and each tool says so, so the client checks each one. */
const RESULTS_SCHEMA = {
  type: 'object',
  properties: { results: { type: 'array', items: { type: 'object' } }, total: { type: 'number' } },
  required: ['results'],
};
const TOOLS = ['nxis_list_types', 'nxis_query', 'nxis_get'].map((name) => ({
  name,
  description: `The stub site's ${name}.`,
  inputSchema: { type: 'object', properties: {}, additionalProperties: true },
  outputSchema: RESULTS_SCHEMA,
  annotations: { readOnlyHint: true },
}));
let mcpCalls = [];
function mcpServer() {
  const server = new Server({ name: 'csp-stub', version: '1.0.0' }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async () => {
    mcpCalls.push({ method: 'tools/list' });
    return { tools: TOOLS };
  });
  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    mcpCalls.push({ method: 'tools/call', name: req.params.name, arguments: req.params.arguments });
    // The visitor's read (schema_type Event) gets the events; connecting's own reads (actions, pages) get none.
    const type = req.params.arguments?.filter?.schema_type;
    const results = type === 'Event' ? EVENTS : type === 'ImageObject' ? [PHOTO()] : [];
    const out = { results, total: results.length };
    return { content: [{ type: 'text', text: JSON.stringify(out) }], structuredContent: out };
  });
  return server;
}
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'content-type, accept, mcp-session-id, mcp-protocol-version, last-event-id',
  'Access-Control-Expose-Headers': 'mcp-session-id, mcp-protocol-version',
};
const mcp = createServer(async (req, res) => {
  for (const [k, v] of Object.entries(CORS)) res.setHeader(k, v);
  if (req.method === 'OPTIONS') {
    res.writeHead(204).end();
    return;
  }
  if (new URL(req.url, 'http://x').pathname !== '/mcp') {
    res.writeHead(404).end();
    return;
  }
  // Stateless: a server and a transport per request.
  const server = mcpServer();
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on('close', () => {
    transport.close();
    server.close();
  });
  const body = await read(req);
  await server.connect(transport);
  await transport.handleRequest(req, res, body ? JSON.parse(body) : undefined);
});
const MCP = `http://127.0.0.1:${await listen(mcp)}`;

// ── The site ───────────────────────────────────────────────────────────────────────────────────────────────────
const STRICT = [
  "default-src 'self'",
  "img-src 'self' data:",
  "style-src 'self'",
  `script-src 'self' ${HARNESS}`,
  `connect-src 'self' ${HARNESS} ${MCP}`,
].join('; ');
/** The same, with inline styles allowed: what the harness needed before, to compare computed styles against. */
const RELAXED = STRICT.replace("style-src 'self'", "style-src 'self' 'unsafe-inline'");
const page = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Strict CSP</title><link rel="stylesheet" href="/site.css"></head>
<body>
<main><h1>A site with a strict Content Security Policy</h1></main>
<script type="module" src="${HARNESS}/harness/${version}/ui.js" integrity="${manifest.files['ui.js'].integrity}" crossorigin="anonymous"></script>
<script type="module" src="/boot.js"></script>
</body>
</html>`;
const boot = `const { createProxyProvider } = await import('${HARNESS}/harness/${version}/proxy.js');
await customElements.whenDefined('nxis-agent');
const el = document.createElement('nxis-agent');
el.modelProvider = createProxyProvider({ endpoint: '/api/agent' });
el.handoff = { relay: '/api/handoff', targets: { quote: { kind: 'agent', label: 'Group quotes' } } };
document.body.append(el);
window.__booted = true;
`;
/** The page's own styles, which the element's \`:host { all: initial }\` must keep out of the chat. */
const SITE_CSS = 'body { font-family: Georgia, serif; letter-spacing: 3px; line-height: 2; color: rgb(200, 0, 0); margin: 2rem; }';

/** The stub model: each visitor message first calls a tool, then the step after a read answers in words. */
let proxyCalls = [];
function model(body) {
  const last = body.messages.at(-1);
  const said = last?.role === 'user' ? String(last.content) : '';
  const tool = (re) => body.tools?.find((t) => re.test(t.name));
  if (said.includes(Q_PHOTO) && tool(/nxis_query/)) return { text: '', call: { name: tool(/nxis_query/).name, args: { schema_type: 'ImageObject', limit: 1 } } };
  if (said.includes(Q_EVENTS) && tool(/nxis_query/)) return { text: '', call: { name: tool(/nxis_query/).name, args: { schema_type: 'Event', limit: 5 } } };
  if (said.includes(Q_QUOTE) && tool(/transfer_to_agent/)) {
    const args = { target: 'quote', reason: 'A quote for a group', summary: 'The visitor wants a group quote for Field Days Denver.' };
    return { text: '', call: { name: tool(/transfer_to_agent/).name, args } };
  }
  const quoting = body.messages.some((m) => m.role === 'user' && String(m.content).includes(Q_QUOTE));
  return { text: quoting ? 'Handing you over to group quotes.' : ANSWER };
}

/** The relay's one target, scripted: an answer with a card, a cite and an id, and the intake surface. */
let relayCalls = [];
const ext = (data) => ({ data, mediaType: 'application/json', metadata: { extension: 'https://nxis.ai/a2a/handoff/v1' } });
function relayTurn() {
  const festival = EVENTS[0];
  return [
    { task: { id: 't1', contextId: 'c1', status: { state: 'TASK_STATE_WORKING' } } },
    {
      statusUpdate: {
        taskId: 't1',
        contextId: 'c1',
        status: {
          state: 'TASK_STATE_INPUT_REQUIRED',
          message: {
            messageId: 'm1',
            role: 'ROLE_AGENT',
            parts: [
              { text: REMOTE_TEXT },
              ext({ handoff: 'answer', answerId: 'a-1', cards: [festival], cites: [{ claim: 0, id: festival['@id'] }] }),
              ext({ handoff: 'surface', messages: [INTAKE] }),
            ],
          },
        },
      },
    },
  ];
}

const site = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const path = url.pathname;
  const send = (type, body, extra = {}) => res.writeHead(200, { 'Content-Type': type, ...extra }).end(body);
  const json = (body, extra) => send('application/json', JSON.stringify(body), extra);
  if (path === '/') return send('text/html; charset=utf-8', page, { 'Content-Security-Policy': url.searchParams.has('relaxed') ? RELAXED : STRICT });
  if (path === '/boot.js') return send('text/javascript; charset=utf-8', boot);
  if (path === '/photos/railspur.png') return send('image/png', Buffer.from(PIXEL.split(',')[1], 'base64'));
  if (path === '/site.css') return send('text/css; charset=utf-8', SITE_CSS);
  if (path === '/.well-known/ai-catalog.json') return json({ specVersion: '1.0', entries: [{ type: 'mcp-server', url: '/server-card.json' }] });
  if (path === '/server-card.json') {
    return json({ name: 'csp-stub', title: 'Strict CSP stub', remotes: [{ type: 'streamable-http', url: `${MCP}/mcp` }], _meta: { 'ai.nxis/publicTools': TOOLS.map((t) => t.name) } });
  }
  if (path === '/api/agent' && req.method === 'POST') {
    const parsed = JSON.parse(await read(req));
    proxyCalls.push(parsed);
    return json({ ...model(parsed), usage: { promptTokens: 12, outputTokens: 5 }, model: 'Stub' });
  }
  if (path === '/api/handoff' && req.method !== 'POST') {
    return json({ targets: [{ name: 'quote', kind: 'agent', label: 'Group quotes', available: true, transcript: false }] });
  }
  // The relay's agent cards, beside it: none, so the page's config describes the target.
  if (path === '/api/agents') return json({ agents: [] });
  if (path === '/api/handoff/quote' && req.method === 'POST') {
    const rpc = JSON.parse(await read(req));
    relayCalls.push(rpc.method);
    if (rpc.method === 'SendStreamingMessage') {
      const events = relayTurn().map((e) => `data: ${JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result: e })}\n\n`).join('');
      return send('text/event-stream', events, { 'Nxis-Handoff-Key': 'k-1' });
    }
    const task = { id: 't1', contextId: 'c1', status: { state: 'TASK_STATE_INPUT_REQUIRED' }, history: [] };
    return json({ jsonrpc: '2.0', id: rpc.id, result: rpc.method === 'SendMessage' ? { task } : task });
  }
  res.writeHead(404).end();
});
const SITE = `http://localhost:${await listen(site, 'localhost')}`;

// ── In the page ────────────────────────────────────────────────────────────────────────────────────────────────
/**
 * Computed styles of what the chat draws, each found through every shadow root: what a strict policy would have
 * left unstyled. Runs in the page.
 */
function computed() {
  const all = (root, sel, out = []) => {
    out.push(...root.querySelectorAll(sel));
    for (const el of root.querySelectorAll('*')) if (el.shadowRoot) all(el.shadowRoot, sel, out);
    return out;
  };
  const one = (sel) => all(document, sel)[0] ?? null;
  const pick = (el, props) => {
    if (!el) return null;
    const cs = getComputedStyle(el);
    return Object.fromEntries(props.map((p) => [p, cs.getPropertyValue(p)]));
  };
  const host = document.querySelector('nxis-agent');
  const box = ['display', 'position', 'color', 'background-color', 'font-family', 'font-size', 'border-radius', 'padding-top', 'gap'];
  return {
    host: pick(host, ['letter-spacing', 'line-height', 'font-family', 'color']),
    launcher: pick(host.shadowRoot.querySelector('.launcher'), box),
    panel: pick(host.shadowRoot.querySelector('.overlay .main'), box),
    composer: pick(host.shadowRoot.querySelector('.composer textarea'), box),
    eventDate: pick(one('.ra-date'), box),
    eventRow: pick(one('.ra-evrow, .ra-row'), box),
    markdown: pick(one('.md strong'), ['font-weight', 'color']),
    markdownList: pick(one('.md ul'), ['padding-left', 'margin-top', 'list-style-type']),
    sources: pick(one('.ra-srow'), box),
    feedback: pick(one('.fb'), box),
    feedbackButton: pick(one('.fb [data-feedback]'), [...box, 'width', 'height']),
    stepBars: pick(one('.bars'), ['display', 'grid-template-columns', 'gap']),
    stepBar: pick(one('.bars i.on'), ['height', 'background-color', 'border-radius']),
    segment: pick(one('.seg'), ['display', 'grid-template-columns']),
    segmentN: one('.seg')?.style.getPropertyValue('--n') ?? null,
    barsN: one('.bars')?.style.getPropertyValue('--n') ?? null,
    surface: pick(one('.surface'), ['width', 'max-width', 'margin-top']),
    // The harness's Image draws its <img> in its own shadow root.
    photo: pick(one('nxis-a2ui-image')?.shadowRoot?.querySelector('img') ?? null, ['object-fit', 'display', 'width', 'height', 'max-width', 'border-radius']),
    // What carries a style attribute, all of it set through CSSOM; the same list as with inline styles allowed.
    cssomStyled: all(document, '[style]')
      .filter((el) => el !== host)
      .map((el) => `${el.tagName.toLowerCase()}.${el.className}`),
  };
}

// ── The run ────────────────────────────────────────────────────────────────────────────────────────────────────
const failures = [];
const browser = await chromium.launch();

/** One visit: the whole scenario on the page with `policy`, returning what it saw. */
async function visit(relaxed) {
  mcpCalls = [];
  proxyCalls = [];
  relayCalls = [];
  const violations = [];
  const warnings = [];
  const errors = [];
  const context = await browser.newContext({ viewport: { width: 1100, height: 900 } });
  // Before any page script, so a violation during load is caught too. Playwright's init scripts are not subject
  // to the page's policy.
  await context.addInitScript(() => {
    window.__csp = [];
    document.addEventListener('securitypolicyviolation', (e) => {
      window.__csp.push({ directive: e.effectiveDirective, blocked: e.blockedURI, source: e.sourceFile, line: e.lineNumber, sample: e.sample });
    });
  });
  const tab = await context.newPage();
  tab.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  tab.on('console', (m) => {
    const text = m.text().trim();
    if (/Content Security Policy|unsafe-eval|unsafe-inline/i.test(text)) violations.push(`console ${m.type()}: ${text}`);
    else if (m.type() === 'error' && !/^Failed to load resource/.test(text)) errors.push(`console error: ${text}`);
    if (/falling back to card publicTools/.test(text)) errors.push(`tools/list failed: ${text}`);
    if (m.type() === 'warning') warnings.push(text);
  });
  tab.on('response', (r) => {
    if (r.status() >= 400) errors.push(`${r.status()} ${r.url()}`);
  });
  const step = async (name, fn) => {
    try {
      await fn();
    } catch (err) {
      const thread = await tab.evaluate(() => document.querySelector('nxis-agent')?.shadowRoot?.querySelector('.thread')?.innerText).catch(() => '');
      throw new Error(`${name}: ${err.message.split('\n')[0]}\n    thread: ${(thread ?? '').replace(/\s+/g, ' ').slice(0, 500)}\n    MCP: ${mcpCalls.map((c) => c.name ?? c.method).join(', ')}; completions: ${proxyCalls.length}; relay: ${relayCalls.join(', ')}\n    warnings: ${warnings.join(' | ').slice(0, 800)}`);
    }
  };
  const agent = tab.locator('nxis-agent');
  const send = async (text) => {
    const input = tab.locator('nxis-agent .composer textarea');
    await input.fill(text);
    await input.press('Enter');
  };
  let seen;
  try {
    await step('load', async () => {
      const csp = await (await tab.goto(relaxed ? `${SITE}/?relaxed` : SITE)).headerValue('content-security-policy');
      if (csp !== (relaxed ? RELAXED : STRICT)) throw new Error('the page was not served with the policy');
      await tab.waitForFunction(() => window.__booted, null, { timeout: 30_000 });
    });
    await step('open the chat', async () => {
      await agent.locator('.launcher').click();
      await agent.locator('.composer textarea').waitFor({ state: 'visible', timeout: 10_000 });
    });
    await step('the events, the markdown and its Sources', async () => {
      await send(Q_EVENTS);
      await agent.locator('.ra-date').first().waitFor({ timeout: 30_000 });
      await agent.locator('.md strong', { hasText: 'Field Days Denver' }).first().waitFor({ timeout: 30_000 });
      await agent.locator('.ra-srow').first().waitFor({ timeout: 15_000 });
    });
    await step('a photo, drawn by the renderer', async () => {
      // `a2ui="a2ui-results"` draws results with the A2UI renderer's own cards, whose Image sets its fit as a style.
      await agent.evaluate((el) => el.setAttribute('a2ui', 'a2ui-results'));
      await send(Q_PHOTO);
      await agent.locator('nxis-a2ui-image img[src$="/photos/railspur.png"]').first().waitFor({ state: 'attached', timeout: 30_000 });
      await agent.evaluate((el) => el.removeAttribute('a2ui'));
    });
    await step('the handoff: feedback, Sources and the steps', async () => {
      await send(Q_QUOTE);
      const go = agent.locator('.action-card button.ac-btn.primary').last();
      await go.waitFor({ state: 'visible', timeout: 30_000 });
      await go.click();
      await agent.getByText(REMOTE_TEXT).first().waitFor({ timeout: 30_000 });
      await agent.locator('.remote[data-answer-id] .fb [data-feedback="up"]').waitFor({ timeout: 15_000 });
      await agent.locator('.bars i.on').first().waitFor({ timeout: 15_000 });
      await agent.locator('.seg .chip').first().waitFor({ timeout: 15_000 });
    });
    await step('a vote', async () => {
      const up = agent.locator('.remote[data-answer-id] .fb [data-feedback="up"]');
      await up.click();
      await tab.waitForFunction(
        () => {
          const find = (root) => root.querySelector('.fb [data-feedback="up"]') ?? [...root.querySelectorAll('*')].map((e) => e.shadowRoot && find(e.shadowRoot)).find(Boolean);
          return find(document)?.getAttribute('aria-pressed') === 'true';
        },
        null,
        { timeout: 10_000 },
      );
    });
    // Lazy chunks, late sheets, and anything a reply's view draws after it settles.
    await tab.waitForTimeout(500);
    seen = await tab.evaluate(computed);
    if (!relaxed) await tab.screenshot({ path: SHOT });
  } catch (err) {
    errors.push(err.message);
  }
  for (const v of await tab.evaluate(() => window.__csp ?? []).catch(() => [])) violations.push(`securitypolicyviolation: ${JSON.stringify(v)}`);
  await context.close();
  return { seen, violations, errors, mcp: [...mcpCalls], completions: proxyCalls.length, relay: [...relayCalls] };
}

try {
  const strict = await visit(false);
  const relaxed = await visit(true);
  failures.push(...strict.errors, ...strict.violations);
  if (relaxed.errors.length) failures.push(...relaxed.errors.map((e) => `with 'unsafe-inline': ${e}`));

  const s = strict.seen;
  if (s) {
    const lists = strict.mcp.filter((c) => c.method === 'tools/list').length;
    if (!lists) failures.push('the MCP stub never got tools/list');
    // Every style applied: the same computed styles as with inline styles allowed.
    for (const [key, value] of Object.entries(s)) {
      if (value === null) failures.push(`nothing to measure for ${key}`);
      else if (relaxed.seen && JSON.stringify(value) !== JSON.stringify(relaxed.seen[key])) {
        failures.push(`${key} differs from the page with 'unsafe-inline':\n    strict:  ${JSON.stringify(value)}\n    relaxed: ${JSON.stringify(relaxed.seen[key])}`);
      }
    }
    // And they are the chat's styles, not the browser's defaults or the page's.
    const checks = [
      ['the launcher is fixed', s.launcher?.position === 'fixed'],
      [':host { all: initial } keeps the page\'s letter-spacing out', s.host?.['letter-spacing'] === 'normal'],
      [':host { all: initial } keeps the page\'s color out', s.host?.color !== 'rgb(200, 0, 0)'],
      ['the host has the chat\'s font', /Inter/.test(s.host?.['font-family'] ?? '')],
      ["the A2UI Image keeps its fit", s.photo?.['object-fit'] === 'cover'],
      ['the steps progress bar is a grid of 3', s.stepBars?.display === 'grid' && s.stepBars['grid-template-columns'].split(' ').length === 3],
      ['a done step is drawn', s.stepBar?.height === '4px'],
      ['the segmented control is a grid of 2', s.segment?.display === 'grid' && s.segment['grid-template-columns'].split(' ').length === 2],
      ['--n is set through CSSOM', s.barsN === '3' && s.segmentN === '2'],
      ['the feedback controls are laid out', s.feedback && s.feedback.display !== 'block' && s.feedback.display !== 'inline'],
    ];
    for (const [what, ok] of checks) if (!ok) failures.push(`${what}: ${JSON.stringify(s)}`);
  }

  console.log(`csp-check: ${version} from ${HARNESS}, page on ${SITE}, MCP on ${MCP}`);
  console.log(`  Content-Security-Policy: ${STRICT}`);
  console.log(`  "${Q_EVENTS}" → nxis_query → event cards, a markdown reply and its Sources`);
  console.log(`  "${Q_PHOTO}" (a2ui="a2ui-results") → nxis_query → nxis-a2ui-image, its fit through CSSOM`);
  console.log(`  "${Q_QUOTE}" → transfer_to_agent → Send → an answer with Sources, 👍 and 👎, and the intake steps; 👍 pressed`);
  console.log(`  MCP: ${strict.mcp.filter((c) => c.method === 'tools/list').length} tools/list, ${strict.mcp.filter((c) => c.method === 'tools/call').length} tools/call; ${strict.completions} completion(s); relay: ${strict.relay.join(', ')}`);
  console.log(`  ${strict.violations.length} CSP violation(s); computed styles of ${Object.keys(s ?? {}).length - 3} elements compared with the page allowing 'unsafe-inline'`);
  console.log(`  screenshot: ${SHOT}`);
} catch (err) {
  failures.push(err.message);
} finally {
  await browser.close();
  harness.close();
  mcp.close();
  site.close();
}

console.log(failures.length ? `\ncsp check FAILED:\n  - ${failures.join('\n  - ')}` : '\ncsp check ok');
process.exit(failures.length ? 1 : 0);
