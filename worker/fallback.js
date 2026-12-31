// The answer for a path the assets don't have. wrangler.jsonc sets no
// not_found_handling, so the assets serve every file they have without this
// Worker and hand it each path they don't (and a run_worker_first path that
// index.js doesn't answer, such as a POST). Under /assets/, where Vite names
// each file by its content, it is a name the build being served doesn't
// have: a page of the build before asking for its files after a deploy, or
// one of the next build asking a location the deploy hasn't reached yet.
// That gets a 404 nobody keeps: the assets' single-page fallback answered it
// with index.html, which public/_headers' /assets/* rule kept for a year as
// the file. Any other path is the app's: index.html, as that fallback
// answered it (its status, type and headers; a 405 to another method).
import {notFound} from './cacheControl.js';

export const BUILD_FILES_PATH = '/assets/';

/**
 * @param {Request} request
 * @param {Env} env
 * @returns {Promise<Response>}
 */
export const fallback = async (request, env) => (new URL(request.url).pathname.startsWith(BUILD_FILES_PATH)
  ? notFound()
  : env.ASSETS.fetch(new Request(new URL('/', request.url), request)));
