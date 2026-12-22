// The layering rule from AGENTS.md, checked: dependencies point one way,
// `ui -> state -> rules -> army`. Reads every module under src/, worker/ and
// updater/, takes its import specifiers and fails on an import that points up
// a layer. A layer is a top-level directory under src/ (ui, state, rules,
// army, ...); worker/ and updater/ are one each.
// Tests and their fixture modules and the WASM glue are not checked. The
// app's entry files (src/App.jsx, main.jsx) wire everything together by
// design: they may import any layer but pipeline/.
import assert from 'node:assert/strict';
import {readdirSync, readFileSync, statSync} from 'node:fs';
import {dirname, join, relative, resolve, sep} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

// What each layer may not import. Anything not listed (share/, matchup/,
// worker/...) may import what it needs, except ui/: only ui/ and the entry
// files draw. data/ loads the army and checks it (data/invariants.js) with
// state/, rules/ and search/, so nothing below it imports data/: no cycle.
const BOTTOM = ['rules', 'army', 'search', 'engine', 'results', 'lib', 'i18n'];
/** @type {Record<string, string[]>} */
const FORBIDDEN = {
  app: [],
  ui: [],
  // state/ reads the army through army/, never the search index's builder.
  state: ['ui', 'search', 'data'],
  ...Object.fromEntries(BOTTOM.map((layer) => [layer, ['ui', 'state', 'data']])),
};
FORBIDDEN.engine = [...FORBIDDEN.engine, 'rules'];
// pipeline/ builds army.json from the Army API's files and checks it with
// data/. Only scripts/ (fetch-army, and the build's data source that
// vite.config.js loads) and the updater Worker (updater/, its own Worker)
// run it: no other layer imports it, the entry files and ui/ included. Nor
// does worker/, the site's Worker: it serves the app and the cards, and a
// 128 MB isolate has no room for the pipeline besides. Nothing here imports
// updater/: it is an entry of its own (scripts/updater/ runs it, to measure).
const RUN_PIPELINE = ['pipeline', 'updater'];
const forbiddenFrom = (layer) => [
  ...(FORBIDDEN[layer] ?? ['ui']),
  ...(RUN_PIPELINE.includes(layer) ? [] : ['pipeline']),
  ...(layer === 'updater' ? [] : ['updater']),
];

const SKIP_DIRS = new Set([join('src', 'engine', 'wasm'), 'node_modules']);
// test*.mjs: a test fixture module (src/rules/testFixtures.mjs), read by tests only.
const isModule = (f) => /\.(js|jsx|mjs)$/.test(f) && !/\.test\.mjs$/.test(f) && !/^test[A-Z]\w*\.mjs$/.test(f);

function* modules(dir) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (SKIP_DIRS.has(relative(ROOT, path))) continue;
    if (statSync(path).isDirectory()) yield* modules(path);
    else if (isModule(name)) yield path;
  }
}

// Static `import x from '…'` / `export … from '…'` and dynamic `import('…')`
// specifiers. Lines that are comments are skipped, so prose about imports
// does not count. A JSDoc block (`/** … */`) is types, not prose: every
// `import('…')` in it is read, on whichever line of the block it sits.
// A statement whose `{` list runs over several lines (`import {\n a,\n} from
// '…'`) is joined up to its `}` first, so its `from` is read too.
const STATIC = /^\s*(?:import|export)\b[^'"]*?\bfrom\s*['"]([^'"]+)['"]/;
const OPENS_LIST = /^\s*(?:import|export)\s+(?:[\w$]+\s*,\s*)?\{[^}]*$/;
const SIDE_EFFECT = /^\s*import\s*['"]([^'"]+)['"]/;
const DYNAMIC = /\bimport\(\s*['"]([^'"]+)['"]\s*\)/g;
// With types false, only what runs: the JSDoc type imports are left out.
export function specifiers(source, {types = true} = {}) {
  const out = [];
  let inJsdoc = false;
  let open = null;
  for (const raw of source.split('\n')) {
    if (open !== null) {
      open += ` ${raw}`;
      if (!raw.includes('}')) continue;
    } else if (OPENS_LIST.test(raw)) {
      open = raw;
      continue;
    }
    const line = open ?? raw;
    open = null;
    if (inJsdoc || /^\s*\/\*\*/.test(line)) {
      if (types) for (const d of line.matchAll(DYNAMIC)) out.push(d[1]);
      // The block goes on unless it closes on this line (after its `/**`).
      inJsdoc = !line.replace(/^\s*\/\*\*/, '').includes('*/');
      continue;
    }
    if (/^\s*(\/\/|\*|\/\*)/.test(line)) continue;
    const m = STATIC.exec(line) ?? SIDE_EFFECT.exec(line);
    if (m) out.push(m[1]);
    // An inline JSDoc cast (`/** @type {import('…').T} */ (x)`) is a type too.
    for (const d of (types ? line : line.replace(/\/\*\*.*?\*\//g, '')).matchAll(DYNAMIC)) out.push(d[1]);
  }
  return out;
}

// Every module `entry` loads when it runs, and the bare specifiers
// (packages, `node:`, `virtual:`) they name: [files, bare].
/** @param {string} entry */
function importGraph(entry) {
  const files = new Set([entry]);
  const bare = new Set();
  for (const file of files) {
    for (const spec of specifiers(readFileSync(file, 'utf8'), {types: false})) {
      if (spec.startsWith('.')) files.add(resolve(dirname(file), spec));
      else bare.add(spec);
    }
  }
  return [[...files].map((f) => relative(ROOT, f)), [...bare]];
}

// 'src/ui/x.js' -> 'ui'; 'worker/x.js' -> 'worker'; 'updater/x.js' ->
// 'updater'; 'src/App.jsx' -> 'app'.
function layerOf(path) {
  const parts = relative(ROOT, path).split(sep);
  if (parts[0] === 'worker' || parts[0] === 'updater') return parts[0];
  if (parts[0] === 'src') return parts.length > 2 ? parts[1] : 'app';
  return null;
}

test('layering: dependencies point one way (ui -> state -> rules -> army)', () => {
  const violations = [];
  for (const dir of ['src', 'worker', 'updater']) {
    for (const file of modules(join(ROOT, dir))) {
      // Every module under these is in a layer.
      const from = /** @type {string} */ (layerOf(file));
      const forbidden = forbiddenFrom(from);
      for (const spec of specifiers(readFileSync(file, 'utf8'))) {
        if (!spec.startsWith('.')) continue;
        const to = layerOf(resolve(dirname(file), spec));
        if (to && to !== from && forbidden.includes(to)) {
          violations.push(`${relative(ROOT, file)} imports '${spec}' (${from} -> ${to})`);
        }
      }
    }
  }
  assert.deepEqual(violations, [], `imports that point up a layer:\n  ${violations.join('\n  ')}`);
});

// The rules word what they say as message descriptors (i18n/message.js) and
// never translate: only ledger.js, the renderer, reads the translator, so a
// language change re-renders without re-deriving (state/useMatchupView.js).
test('layering: rules/ (but the ledger) never import the translator', () => {
  const offenders = [];
  for (const file of modules(join(ROOT, 'src', 'rules'))) {
    if (relative(ROOT, file) === join('src', 'rules', 'ledger.js')) continue;
    for (const spec of specifiers(readFileSync(file, 'utf8'))) {
      if (/\/i18n\/(index|en|es)\.js$/.test(spec)) offenders.push(`${relative(ROOT, file)} imports '${spec}'`);
    }
  }
  assert.deepEqual(offenders, []);
});

// The army data's helpers word what they say the same way (weaponNameMsg,
// ammoMsg): army/ reaches i18n/ only for the descriptors, never the
// translator.
test('layering: army/ imports only i18n/message.js from i18n/', () => {
  const offenders = [];
  for (const file of modules(join(ROOT, 'src', 'army'))) {
    for (const spec of specifiers(readFileSync(file, 'utf8'))) {
      if (/\/i18n\//.test(spec) && !/\/i18n\/message\.js$/.test(spec)) offenders.push(`${relative(ROOT, file)} imports '${spec}'`);
    }
  }
  assert.deepEqual(offenders, []);
});

test('layering: specifiers() reads static (one line or several), re-export, dynamic and JSDoc type imports, not comments', () => {
  const src = [
    "import a from './a.js';",
    "import {b, c as d} from '../b/c.js';",
    "import {",
    "  m1,",
    "  m2 as m3,",
    "} from './multi.js';",
    "import M, {",
    "  n,",
    "} from './multi-default.js';",
    "export {",
    "  o,",
    "} from './multi-export.js';",
    "export {",
    "  local,",
    "};",
    "export {e} from './e.js';",
    "import './side.css';",
    "// import x from './comment.js';",
    " * import y from './doc.js';",
    "const f = () => import('./f.js');",
    "/**",
    " * @param {import('../ui/x.js').T | import('../ui/y.js').U} g",
    " * @param {{a: number,",
    " *   b: import('../ui/Chips.jsx').Foo}} p",
    " */",
    "/** @typedef {import('../h.js').H} H */",
    "const v = /** @type {import('../i.js').I} */ (w);",
    "// a type import('./prose.js') in prose",
    "// x ??= import('./lazy.js')",
  ].join('\n');
  assert.deepEqual(specifiers(src), ['./a.js', '../b/c.js', './multi.js', './multi-default.js', './multi-export.js', './e.js', './side.css', './f.js', '../ui/x.js', '../ui/y.js', '../ui/Chips.jsx', '../h.js', '../i.js']);
  assert.deepEqual(specifiers(src, {types: false}), ['./a.js', '../b/c.js', './multi.js', './multi-default.js', './multi-export.js', './e.js', './side.css', './f.js']);
});

// The updater Worker (updater/index.js) downloads with armyApi, builds with
// buildArmy (reading snapshots with snapshot.js) and checks with
// armyInvariants: nothing they load may need a browser, Vite or Node, or
// draw (ui/). So the one package they load is valibot (the schemas), and the
// Worker's entry the runtime's own email module; a new one (React,
// `virtual:`, `node:`...) is checked by hand before it is added here.
/** @type {[string, string[]][]} */
const WORKER_SAFE = [
  [join('src', 'data', 'invariants.js'), ['valibot']],
  [join('src', 'pipeline', 'buildArmy.js'), ['valibot']],
  [join('src', 'pipeline', 'snapshot.js'), ['valibot']],
  [join('src', 'pipeline', 'armyApi.js'), ['valibot']],
  [join('updater', 'index.js'), ['cloudflare:email', 'valibot']],
];
for (const [entry, packages] of WORKER_SAFE) {
  test(`layering: ${entry} loads only ${packages.join(' and ')}, and no ui/ module`, () => {
    const [files, bare] = importGraph(join(ROOT, entry));
    assert.ok(files.includes(join('src', 'state', 'matchupView.js')) && files.includes(join('src', 'search', 'buildIndex.js')), files.join('\n'));
    assert.deepEqual(files.filter((f) => layerOf(join(ROOT, f)) === 'ui' || /\.jsx$/.test(f)), []);
    assert.deepEqual(bare.sort(), packages);
  });
}
