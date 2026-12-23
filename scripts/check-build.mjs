// After `yarn build`: every file the PWA precaches must be under Workbox's
// per-file limit. Workbox only warns and leaves a bigger file out, which
// silently breaks offline use (the army data chunk is the one at risk).
// And the army chunk is within the army check's estimate and its margin
// (army/invariants.js armyChunkProblems), worked out from the army.json this
// build shipped: a change to how the chunk is written can't leave that check
// passing a release too big to precache.
import {existsSync, readFileSync, readdirSync, statSync} from 'node:fs';
import {ARMY_CHUNK_MARGIN, armyChunkBytes} from '../src/army/invariants.js';
import {PRECACHE_MAX_BYTES, megabytes} from '../src/lib/precache.js';

const dir = new URL('../dist/assets/', import.meta.url);
const files = readdirSync(dir).filter((name) => /\.(js|css|wasm)$/.test(name));
const sizeOf = (name) => statSync(new URL(name, dir)).size;
let failed = false;
for (const name of files) {
  const size = sizeOf(name);
  if (size > PRECACHE_MAX_BYTES) {
    console.error(`${name}: ${megabytes(size)} is over the ${megabytes(PRECACHE_MAX_BYTES)} precache limit (vite.config.js)`);
    failed = true;
  } else if (size > PRECACHE_MAX_BYTES * 0.8) {
    console.warn(`${name}: ${megabytes(size)}, close to the ${megabytes(PRECACHE_MAX_BYTES)} precache limit`);
  }
}
// The chunk's name: vite.config.js chunkFileNames; the army: its writeBundle.
const core = files.find((name) => name.startsWith('army-core-'));
const shipped = new URL('../dist-worker/army.json', import.meta.url);
if (!existsSync(shipped)) {
  console.error('No dist-worker/army.json: run the build first (yarn build)');
  process.exit(1);
}
const estimate = armyChunkBytes(JSON.parse(readFileSync(shipped, 'utf8')));
if (!core) {
  console.error('No army-core chunk in dist/assets/ (vite.config.js chunkFileNames)');
  failed = true;
} else if (sizeOf(core) > estimate * ARMY_CHUNK_MARGIN) {
  console.error(`${core}: ${sizeOf(core)} bytes, over the army check's estimate of ${estimate} and its margin (src/army/invariants.js armyChunkBytes)`);
  failed = true;
}
process.exit(failed ? 1 : 0);
