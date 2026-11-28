# Mounting the chat in Agent Studio

NxisAI's dashboard has an Agent Studio, where a site owner tests their hosted agents exactly as visitors get them. Studio mounts this element with the options below. Any host that shows one agent and no site can do the same. Without these options, nothing changes for a page.

```js
const { createProxyProvider } = await import(`${cdn}/harness/${version}/proxy.js`);
const el = document.createElement('nxis-agent');
el.setAttribute('contained', '');
el.setAttribute('allow-input', '');
el.setAttribute('auto-open', '');
el.setAttribute('report-steps', '');
el.setAttribute('now', '2027-06-05T19:30:00-06:00');
el.setAttribute('page-url', 'https://wrenfield.example/events/');
el.setAttribute('start-with', 'support');
el.setAttribute('mcp-card', 'https://wrenfield.mcp.example/mcp/server-card');
el.setAttribute('guardrails-src', `${edge}/v1/s/${site}/model`);
const headers = { 'Nxis-Studio-Session': session.token };
el.modelProvider = createProxyProvider({ endpoint: `${edge}/v1/s/${site}/model`, headers });
el.requestHeaders = headers;
el.handoff = { relay: `${edge}/v1/s/${site}/handoff` };
el.addEventListener('nxis-step', (e) => show(e.detail));
host.append(el);
```

| Option | What it does |
|---|---|
| `now` / `visitorNow` | Sets the visitor's local date and time: RFC 3339 with its offset. The clock keeps running from there, read as the visitor's wall clock. It drives date phrases such as "this weekend" and "tonight", the day the model is told, what is on now, and open now. |
| `page-url` / `pageUrl` | Sets the page the chat acts as if it is on. It drives page tools, page records and a handoff's page. Leaving that page (an open-page tool, a form on another page) moves the set page instead of the browser, and a page on another site opens in a new tab. |
| `start-with` / `startWith` | Names a handoff target by the relay's name for it. The first message of a new conversation goes straight to that target. |
| `mcp-card` | Names the site's MCP server card. A `contained` element then connects that server's tools. It connects no site actions, because those belong to the page's own origin. |
| `requestHeaders` | Headers sent with this element's requests to the edge: the guardrails copy and the relay (`handoff.headers`). The model provider takes the same headers through `createProxyProvider({ headers })`. |
| `ask(text)`, `newConversation()` | Send as the visitor through the same path as the input, and start a new conversation, for a host with its own input bar. |
| `report-steps` | Makes the element dispatch `nxis-step` events, described below. |

The clock and the page are set once for the whole page, so they apply to every agent on it. The element that set them clears them when it is removed.

## Steps reported to the host

With `report-steps`, the element dispatches `nxis-step` (bubbling, composed) with `{ at, conversationId, kind, ... }`:

| `kind` | Extra fields |
|---|---|
| `tool` | `name`, `args`, `isError`, `count`, `structuredContent`, `meta` (an MCP App's `ui://` resource is in `meta`) |
| `handoff` | the handoff's activity, the same as the `nxis-handoff` event |
| `a2ui` | `surface` (`prompt`, `form` or `results`), and `tool` or `cards` |
| `navigate` | `url` |
| `limit` | `name: 'lookups'`, `reads`, `limit`: the turn ran every read it may, and the model answered from what they found, with no tools. "How it answered" can show it as "Answered from what it found (lookup limit reached)". |
| `reply` | `text`, `sources`: a reply as the visitor sees it, after the markup screen (never a data tag, a written-out call, or the instruction added for one request), including the line said beside a call ("Looking that up."). `sources` are the records it cites, `{ '@id', '@type', name, url }` each, `[]` when it names none. Dispatched once the reply is drawn and its citations are known. The model proxy's AG-UI text is what the model wrote, so a host shows this instead when it has it. |

Nothing is sent anywhere: the events stay on the page. The edge reports what only it sees (model steps, guardrail decisions, the specialists' runs) as the run's AG-UI events. 
