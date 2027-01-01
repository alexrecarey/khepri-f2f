#!/usr/bin/env node
// Makes updater/page/fonts.js, the army updater's status page's typefaces
// (Michroma, JetBrains Mono at 400 and 700, Barlow Semi Condensed; all
// under the SIL Open Font License 1.1, none with a Reserved Font Name),
// and their licences beside it (updater/page/font-licences/):
//
//   node scripts/updater/fonts.mjs
//
// Each comes from google/fonts at COMMIT, checked against its SHA-256, cut
// down to CHARS (a character the page shows that isn't there is drawn in
// the fallback font, as the CSS names it) and compressed to WOFF2 by
// fontTools (pyftsubset; JetBrains Mono is a variable font there, so its
// two weights are made first by its instancer), which uvx runs at a pinned
// version. The page inlines them as data: URLs: it makes no request to
// another host, and a module of text bundles the same in wrangler and
// loads the same in node --test (a .woff2 module would need a loader
// there). Needs network access and uv (uvx).
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const OUT = path.join(ROOT, 'updater/page/fonts.js');
const LICENCES = path.join(ROOT, 'updater/page/font-licences');
const COMMIT = 'd50d12f162efc7bde4ce60f64b03949c56c9f317';
const FONTTOOLS = 'fonttools[woff]==4.69.1';
// Printable ASCII, and the punctuation the page's own words use.
const CHARS = 'U+0020-007E,U+00B7,U+2013,U+2014,U+2018,U+2019,U+201C,U+201D,U+2026,U+2190,U+2192';
// Each source file, its SHA-256, the faces made from it and the licence
// it ships with. Kerning is kept for the proportional two; the monospace
// one needs none, and keeps none of its ligatures (ids and times read as typed).
const FONTS = [
  {family: 'Michroma', weights: [null], features: 'kern', licence: 'Michroma-OFL.txt', dir: 'michroma', file: 'Michroma-Regular.ttf',
    sha256: 'b62301163788bc5b7f8fcac0b74b184e34e1827e577b499ecb724da065098f87'},
  {family: 'JetBrains Mono', weights: [400, 700], features: '', licence: 'JetBrainsMono-OFL.txt', dir: 'jetbrainsmono', file: 'JetBrainsMono[wght].ttf',
    sha256: '48715a42ec242c21e9f02692891e147d022299a52e48d5e413e1a942193ffeda'},
  {family: 'Barlow Semi Condensed', weights: [null], features: 'kern', licence: 'BarlowSemiCondensed-OFL.txt', dir: 'barlowsemicondensed',
    file: 'BarlowSemiCondensed-Regular.ttf', sha256: 'e8c7242f612b13d026e18a94b63b0fd079e91a3faf009d1b6981dbb5f16d1153'},
];

/** @param {string} dir @param {string} file */
const source = (dir, file) => `https://raw.githubusercontent.com/google/fonts/${COMMIT}/ofl/${dir}/${encodeURIComponent(file)}`;
/** @param {string} url */
async function download(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}
/** @param {string[]} args */
const fonttools = (...args) => execFileSync('uvx', ['--from', FONTTOOLS, ...args], {stdio: ['ignore', 'ignore', 'inherit']});

const work = await mkdtemp(path.join(tmpdir(), 'fonts-'));
try {
  const faces = [];
  for (const font of FONTS) {
    const bytes = await download(source(font.dir, font.file));
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    if (sha256 !== font.sha256) throw new Error(`${font.file}: SHA-256 ${sha256}, not ${font.sha256}`);
    const ttf = path.join(work, font.file);
    await writeFile(ttf, bytes);
    await writeFile(path.join(LICENCES, font.licence), await download(source(font.dir, 'OFL.txt')));
    for (const weight of font.weights) {
      const from = weight === null ? ttf : path.join(work, `${weight}.ttf`);
      if (weight !== null) fonttools('fonttools', 'varLib.instancer', ttf, `wght=${weight}`, '--static', '--no-recalc-timestamp', '-q', '-o', from);
      const woff2 = path.join(work, `${font.family}-${weight ?? 400}.woff2`);
      fonttools('pyftsubset', from, `--unicodes=${CHARS}`, `--layout-features=${font.features}`, '--flavor=woff2', '--no-hinting', '--desubroutinize',
        '--name-IDs=0,1,2,3,4,5,6,13,14', `--output-file=${woff2}`);
      const data = (await readFile(woff2)).toString('base64');
      faces.push(`@font-face{font-family:'${font.family}';src:url(data:font/woff2;base64,${data}) format('woff2');font-weight:${weight ?? 400};` +
        'font-style:normal;font-display:swap}');
      console.log(`${font.family} ${weight ?? 400}: ${data.length} bytes of base64`);
    }
  }
  await writeFile(OUT, `// Made by scripts/updater/fonts.mjs, from google/fonts at ${COMMIT}: edit that, and run it again.
// The status page's typefaces (SIL Open Font License 1.1: updater/page/font-licences/), cut down to
// ${CHARS}.
export const FONT_FACES = ${JSON.stringify(faces.join('\n'))};
`);
} finally {
  await rm(work, {recursive: true, force: true});
}
