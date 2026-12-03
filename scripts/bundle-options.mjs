// The esbuild options for the browser bundle of `./ui`: shared by the size budget (scripts/size-budget.mjs) and the
// CDN build (scripts/build-cdn.mjs), so the budget measures what ships. ESM, minified, with code splitting on, so
// every dynamic `import()` stays a chunk of its own that loads only when it runs.

/**
 * Leaves Ajv out of the browser bundle.
 *
 * The MCP SDK's `Client` imports its Ajv validator statically, as the default for clients built without a
 * `jsonSchemaValidator`. The harness always passes one (src/harness/tools/client.ts, the eval-free
 * `@cfworker/json-schema` validator, because Ajv compiles schemas with `new Function` and a strict Content Security
 * Policy blocks that). The SDK's package declares no `sideEffects`, so esbuild can't drop the unused import by
 * itself, and Ajv would still cost about 115 KB raw on page load. This swaps the SDK's Ajv provider for a stand-in
 * that throws if anything ever builds a client without a validator.
 */
const noAjv = {
  name: 'nxis-no-ajv',
  setup(b) {
    b.onResolve({ filter: /\/validation\/ajv-provider\.js$/ }, (args) =>
      /[\\/]@modelcontextprotocol[\\/]sdk[\\/]/.test(args.importer) ? { path: 'ajv-provider', namespace: 'nxis-no-ajv' } : undefined,
    );
    b.onLoad({ filter: /.*/, namespace: 'nxis-no-ajv' }, () => ({
      contents:
        'export class AjvJsonSchemaValidator { constructor() { throw new Error("MCP Client needs a jsonSchemaValidator: Ajv is not in this build"); } }',
      loader: 'js',
    }));
  },
};

export const UI_BUNDLE = Object.freeze({
  bundle: true,
  splitting: true,
  format: 'esm',
  platform: 'browser',
  minify: true,
  plugins: [noAjv],
});
