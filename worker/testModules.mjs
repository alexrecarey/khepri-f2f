// For a test that imports preview.js, or index.js, which imports it: their
// imports as wrangler bundles them (wrangler.jsonc), a .wasm its compiled
// module, a font its bytes. Importing this module registers the hooks, so
// import those after it, with import().
import {registerHooks} from 'node:module';

registerHooks({
  load: (url, context, next) => (/\.(wasm|ttf)$/.test(url)
    ? {format: 'module', shortCircuit: true, source: `import {readFileSync} from 'node:fs';
const bytes = readFileSync(new URL(${JSON.stringify(url)}));
export default ${url.endsWith('.wasm') ? 'new WebAssembly.Module(bytes)' : 'bytes'};`}
    : next(url, context)),
});
