// The service worker's rule for the language files (vite.config.js
// runtimeCaching): the names and search index of the player's language
// (vite.config.js LANG_CHUNKS), left out of the precache. Named by their
// content, so a copy kept never goes stale, and it is used ahead of the
// network for good. So it keeps, and uses, only the file: a 200 that isn't
// HTML. Not a 404, and not the index.html the site's assets answered a name
// they didn't have with before the Worker answered for them
// (worker/fallback.js), which the browser's cache can still hold under the
// name for a year (public/_headers). A file is fetched through that cache,
// where a first visit leaves it before the service worker runs, so that the
// next visit loads offline; only an answer that is HTML is asked of the site
// again, past it (`no-cache`), for the file or a 404. If that fails too
// (offline), so does the fetch: the page never gets index.html for the file.
// Each function is copied into the service worker as written, where nothing
// outside it is in scope.
export const LANGUAGE_CACHE = {
  urlPattern: ({url}) => url.pathname.startsWith('/assets/lang-'),
  handler: /** @type {const} */ ('CacheFirst'),
  options: {
    cacheName: 'language',
    expiration: {maxEntries: 8},
    plugins: [{
      fetchDidSucceed: async ({request, response}) => (
        /^text\/html\b/.test(response.headers.get('content-type') ?? '') ? fetch(request.url, {cache: 'no-cache'}) : response),
      cacheWillUpdate: async ({response}) => (
        response.status === 200 && !/^text\/html\b/.test(response.headers.get('content-type') ?? '') ? response : null),
      cachedResponseWillBeUsed: async ({cachedResponse}) => (
        cachedResponse && !/^text\/html\b/.test(cachedResponse.headers.get('content-type') ?? '') ? cachedResponse : null),
    }],
  },
};
