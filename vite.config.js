import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { PRECACHE_MAX_BYTES } from './src/lib/precache.js'
import { BUILT_FROM, openArmySource } from './scripts/army/source.mjs'
import { VERSIONS_CACHE, buildVersions, devVersions, listedFiles, missingFiles, serveTag, versionFiles, versionsListFile, versionsModule } from './scripts/army/versions.mjs'
import { commitSha } from './scripts/commit.mjs'
import { lazyOnce } from './src/lib/lazyOnce.js'
import { VERSIONS_PATH } from './worker/armyFiles.js'

// Shown in the menu and About: which build this is (armyModules below adds
// which army data). The commit CI names or git's HEAD; when git can't say,
// what CI gave or "unknown" (scripts/commit.mjs).
const commit = () => commitSha().slice(0, 7)

// The army data the app ships: army.json and each other language's names
// file, from where ARMY_DATA says (scripts/army/source.mjs: the committed
// fixture, or a snapshot of Corvus Belli's files built here). Opened once,
// when the config is read: that says which data it is (its id and date,
// `virtual:army-versions` below). Built once per build (or dev server), on
// the first module that needs it, and shared; a failure is forgotten, so the
// next module asks again. Each older version (`virtual:army-versions`) is
// built the same way from its own snapshot, once, after the live one
// (scripts/army/versions.mjs), and so is the test copy a preview and the
// dev server add, from the live one's files (scripts/army/testCopy.mjs).
// src/army/localize.js and src/search/indexes.js are imported only then, by
// a URL the config's bundler can't follow: they and the app's copy they read
// (src/i18n/en.js...) stay out of this config, so editing them hot-updates
// the page instead of restarting the dev server. The flip side: the dev
// server's search indexes, built once, keep the copy they were built with
// until it restarts (a build always builds them afresh).
/** @param {string} file */
const SRC = (file) => new URL(`./src/${file}`, import.meta.url)
/** @param {import('./scripts/army/source.mjs').OpenVersion} source */
async function loadArmyData(source) {
  const [{splitNames}, {searchIndex}, files] = await Promise.all([
    /** @type {Promise<typeof import('./src/army/localize.js')>} */ (import(SRC('army/localize.js').href)),
    /** @type {Promise<typeof import('./src/search/indexes.js')>} */ (import(SRC('search/indexes.js').href)),
    source.files(),
  ])
  /** @type {import('./src/types.js').Army} */
  const army = JSON.parse(files['army.json'])
  /** @type {Record<string, import('./src/types.js').NamesFile>} */
  const names = Object.fromEntries(Object.entries(files).flatMap(([file, text]) => {
    const lang = /^names\.([a-z]+)\.json$/.exec(file)?.[1]
    return lang ? [[lang, JSON.parse(text)]] : []
  }))
  return {files, army, names, split: splitNames(army), searchIndex}
}
// The Worker's copy of army.json (worker/preview.js imports it): outside
// dist/, whose every file is served.
const WORKER_ARMY = new URL('./dist-worker/army.json', import.meta.url)

// The army data -> `virtual:army-core` (rules, no names) and
// `virtual:army-names-<lang>`: the English names split out of army.json at
// build time (src/army/localize.js), so the pipeline keeps writing one
// English file, and each other language's names file as written. And
// `virtual:search-index-<lang>`, each language's search index
// (src/search/indexes.js), built here from those same files rather than
// committed, so it can't go stale.
// The app loads them by version (src/data/army.js): `virtual:army-versions`
// lists the versions the build ships, newest first, each named from its
// built army. The first is the Latest, this data, whose files are the
// modules above. Each older one's files are JSON under dist/army/<id>/
// (scripts/army/versions.mjs), fetched when Settings chooses it. A build
// writes the list as a file too, for a page the next build's service
// worker takes over (src/data/keepPinned.js) and for the site's Worker,
// which reads an older version's files for a link's card
// (worker/linkCards.js). The dev server lists the
// Latest and the test copy, whose files it builds on the first request for
// one (configureServer), and writes no such file.
const ARMY_CORE = 'virtual:army-core'
const NAMES = /^virtual:army-names-([a-z]+)$/
const SEARCH_INDEX = /^virtual:search-index-([a-z]+)$/
const ARMY_VERSIONS = 'virtual:army-versions'
/**
 * @param {{open?: (serve: boolean) => Promise<import('./scripts/army/source.mjs').OpenSource>}} [io]
 *   for the tests (src/data/army.test.mjs): the source, as openArmySource opens it
 */
export function armyModules({open = (serve) => openArmySource(process.env, {serve})} = {}) {
  // The dev server may build from the fixture without being asked; a build
  // may not (scripts/army/source.mjs armyData). Known in config(), the
  // first hook, before anything opens the source.
  let serve = false
  /** @type {import('vite').Logger | undefined} */
  let logger
  const source = lazyOnce(() => open(serve))
  const armyData = lazyOnce(async () => loadArmyData(await source()))
  // Every version, built once: the live one first (armyData), then each
  // older one, one at a time. Its files are kept to emit as the build's.
  const versions = lazyOnce(async () => buildVersions(await source(), {
    live: armyData,
    build: async (version) => versionFiles(version.id, await loadArmyData(version)),
    log: (line) => logger?.info(line),
    warn: (line) => logger?.warn(line),
  }))
  // The dev server's instead: its list, which names the test copy's files
  // by this start's tag without building them, and those files, built the
  // first time one is asked for; a failure is forgotten, so the next
  // request tries again. Its source always has the copy (openArmySource).
  // The list names both from the live army, which it builds (the app's
  // modules need it anyway).
  const tag = serveTag()
  const devSource = async () => /** @type {import('./scripts/army/versions.mjs').DevSource} */ (await source())
  const listed = lazyOnce(async () => devVersions(await devSource(), tag, (await armyData()).army))
  const served = lazyOnce(async () => {
    const { testCopy } = await devSource()
    const { assets } = versionFiles(testCopy.id, await loadArmyData(testCopy), () => tag)
    return new Map(assets.map(({ fileName, text }) => [`/${fileName}`, text]))
  })
  // Why the copy couldn't be made, as the log said it: once each.
  /** @type {Set<string>} */
  const told = new Set()
  /**
   * The dev server's answer for a path under /army/.
   * @param {string | undefined} method
   * @param {string} path
   * @returns {Promise<{status: number, headers: Record<string, string>, text: string}>}
   */
  async function devFile(method, path) {
    const plain = (/** @type {number} */ status, /** @type {string} */ text, headers = {}) => (
      { status, headers: { 'content-type': 'text/plain', 'cache-control': 'no-store', ...headers }, text })
    if (method !== 'GET' && method !== 'HEAD') return plain(405, 'Method not allowed', { allow: 'GET, HEAD' })
    if (!listedFiles(await listed()).includes(path)) return plain(404, 'Not found')
    try {
      // The list names a file in each of the manifest's languages; the
      // pipeline builds those it knows (src/pipeline/buildArmy.js
      // LANGUAGES), so one it no longer does is listed and not built: a 404.
      const text = (await served()).get(path)
      if (text === undefined) return plain(404, 'Not found')
      return { status: 200, headers: { 'content-type': 'application/json' }, text }
    } catch (e) {
      const why = `Army data: the test copy can't be made: ${/** @type {Error} */ (e).message}`
      if (!told.has(why)) logger?.warn(why)
      told.add(why)
      return plain(500, why)
    }
  }
  return {
    name: 'army-modules',
    config(_, {command}) {
      serve = command === 'serve'
    },
    async configResolved(config) {
      logger = config.logger
      const {label, warning} = await source()
      config.logger.info(`Army data: ${label}`)
      if (warning) config.logger.warn(warning)
    },
    // Another language's names file keeps a .json id: Vite's JSON plugin
    // compiles it, as it did when the app imported the file itself.
    resolveId: (id) => {
      const lang = NAMES.exec(id)?.[1]
      if (lang && lang !== 'en') return `\0${id}.json`
      return id === ARMY_CORE || id === ARMY_VERSIONS || lang || SEARCH_INDEX.test(id) ? `\0${id}` : null
    },
    async load(id) {
      if (!id.startsWith('\0')) return null
      const name = id.slice(1)
      // The list holds each older version's file names, which hold their
      // content's hash: every version is built before it can be written,
      // and so is the list's own file. The dev server's names the test
      // copy's by its tag instead.
      if (name === ARMY_VERSIONS) {
        if (serve) return versionsModule(await listed())
        const built = await versions()
        for (const {fileName, text} of [...built.assets, versionsListFile(built.versions)]) this.emitFile({type: 'asset', fileName, source: text})
        return versionsModule(built.versions, built.builtFrom.dropped)
      }
      const index = SEARCH_INDEX.exec(name)?.[1]
      const lang = NAMES.exec(name.replace(/\.json$/, ''))?.[1]
      if (name !== ARMY_CORE && !index && !lang) return null
      const data = await armyData()
      // The index as a JS object literal, not the JSON.parse string army-core
      // uses below: it is read once, on the first search, and as an object
      // literal its chunk is ~105 kB smaller minified (928 -> 823 kB; ~2.5 kB
      // gzipped), so here size wins over parse speed.
      if (index) return `export default ${JSON.stringify(data.searchIndex(data.army, index, data.names[index]))}`
      if (lang && lang !== 'en') {
        if (!data.names[lang]) throw new Error(`No names file for language ${lang}`)
        return JSON.stringify(data.names[lang])
      }
      // JSON.parse of a string literal parses faster than the same object as
      // JS: every screen that shows a trooper waits on the core, so here parse
      // speed wins over the larger chunk (unlike the search index above).
      // The army checks estimate the chunk's size from this form
      // (army/invariants.js armyChunkBytes; scripts/check-build.mjs checks it).
      return `export default JSON.parse(${JSON.stringify(JSON.stringify(lang ? data.split.names : data.split.core))})`
    },
    // The dev server answers for /army/ as the Worker does for a build
    // (worker/armyFiles.js), never with the app's index.html: a file the
    // list names, as JSON; any other path a 404 that nobody keeps, without
    // building anything; a method but GET or HEAD a 405, as the assets
    // answer it. When the test copy can't be made, a file the list names is
    // a 500 that says why, as text, which the service worker doesn't keep
    // either, and the log says why, once (as a preview's build leaves it
    // out).
    // Added here, before Vite's own middlewares, which would answer with
    // index.html, or with an HTML error page.
    /** @param {import('vite').ViteDevServer} server */
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const path = new URL(req.url ?? '/', 'http://localhost').pathname
        if (!path.startsWith(VERSIONS_PATH)) return next()
        devFile(req.method, path).then(({ status, headers, text }) => { res.writeHead(status, headers).end(text) }, next)
      })
    },
    // A build's record of its army data (BUILT_FROM) goes first: one that
    // fails leaves none, not the last build's.
    async buildStart() {
      if (!serve) await rm(BUILT_FROM, {force: true})
    },
    // `vite build` only: every file the list names is in the build, as a
    // file it lists and doesn't write would be a 404 for the app.
    async generateBundle(_, bundle) {
      const missing = missingFiles((await versions()).versions, Object.keys(bundle))
      if (missing.length > 0) this.error(`Army data: the build lists older versions' files it doesn't write: ${missing.join(', ')}`)
    },
    // `vite build` only: the Worker's army.json, the same text the app's came
    // from, then the record of which data that was (and which older
    // versions it built, and left out), for the deploy.
    async writeBundle() {
      await mkdir(new URL('.', WORKER_ARMY), {recursive: true})
      await writeFile(WORKER_ARMY, (await armyData()).files['army.json'])
      await writeFile(BUILT_FROM, `${JSON.stringify((await versions()).builtFrom)}\n`)
    },
  }
}

// Per-language chunks get a lang-<what>.<lang> name: the PWA leaves them out
// of the precache (each player caches only their own language, on first use).
/** @type {[RegExp, string][]} */
const LANG_CHUNKS = [
  [/army-names-([a-z]+)(?:\.json)?$/, 'lang-names.$1'],
  [/search-index-([a-z]+)$/, 'lang-search.$1'],
]
const chunkFileNames = (chunk) => {
  for (const [re, name] of LANG_CHUNKS) {
    const m = re.exec(chunk.facadeModuleId ?? '')
    if (m) return `assets/${m[0].replace(re, name)}-[hash].js`
  }
  if (/army-core$/.test(chunk.facadeModuleId ?? '')) return 'assets/army-core-[hash].js'
  return 'assets/[name]-[hash].js'
}

// https://vitejs.dev/config/
export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(commit()),
    // Preview builds keep the dev tools (src/devTools.js); yarn build:preview sets it.
    __PREVIEW__: JSON.stringify(process.env.PREVIEW === '1'),
  },
  plugins: [
    react(),
    armyModules(),
    VitePWA({
      registerType: 'autoUpdate',
      manifest: {
        name: 'Infinity the Calculator',
        short_name: 'Infinity Calculator',
        description: 'An app for simulating face to face results from Infinity the Game by Corvus Belli.',
        theme_color: '#121212',
        icons: [
          {
            src: 'khepri_f2f.svg',
            sizes: '48x48 72x72 96x96 128x128 192x192 256x256 512x512',
            type: 'image/svg+xml',
            purpose: 'any maskable'
          },
          {
            src: 'android-chrome-192x192.png',
            sizes: '192x192',
            type: 'image/png'
          },
          {
            src: 'android-chrome-512x512.png',
            sizes: '512x512',
            type: 'image/png'
          },
          {
            src: 'apple-touch-icon.png',
            sizes: '180x180',
            type: 'image/png'
          },
        ]
      },
      workbox: {
        // The dice engine's .wasm is precached too, so the calculator works offline.
        globPatterns: ['**/*.{js,css,html,svg,png,wasm}'],
        globIgnores: ['**/lang-*'],
        // Unit crests come from the Worker (/crests/*, R2): too many to
        // precache; each is cached the first time it shows (runtimeCaching).
        // The army data chunk (~1.9 MB minified) stays precached for offline
        // use: a release too big for it fails the army checks
        // (army/invariants.js armyChunkProblems), and scripts/check-build.mjs
        // fails the build check if any file outgrows this.
        maximumFileSizeToCacheInBytes: PRECACHE_MAX_BYTES,
        cleanupOutdatedCaches: true,
        runtimeCaching: [
          {
            // Names and search index of the player's language (LANG_CHUNKS):
            // hashed file names, so a cached copy never goes stale.
            urlPattern: ({ url }) => url.pathname.startsWith("/assets/lang-"),
            handler: "CacheFirst",
            options: {
              cacheName: "language",
              expiration: { maxEntries: 8 },
              cacheableResponse: { statuses: [200] },
            },
          },
          // An older army version's files, once the app fetches one.
          VERSIONS_CACHE,
          {
            urlPattern: ({ url }) => url.pathname.startsWith("/crests/"),
            // CB can update a crest under the same name.
            handler: "StaleWhileRevalidate",
            options: {
              cacheName: "crests",
              expiration: { maxEntries: 400 },
              cacheableResponse: { statuses: [200] },
            },
          },
          {
            // Build assets the precache leaves out (other file types).
            urlPattern: ({ url }) => url.pathname.startsWith("/assets"),
            handler: "StaleWhileRevalidate",
            options: {
              cacheName: "assets",
              cacheableResponse: {
                statuses: [0, 200],
              },
            },
          },
        ],
      },
      devOptions: {
        enabled: true
    }})],

  build: {
    sourcemap: true,
    rollupOptions: { output: { chunkFileNames } },
  },
  // The engine worker is a module worker (src/engine/worker.js).
  worker: {
    format: 'es'
  }
})

