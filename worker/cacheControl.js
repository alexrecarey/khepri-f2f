// The Cache-Control of what never changes under its URL, so caches may keep
// it for good: a link preview's image (preview.js), an older army version's
// file (armyFiles.js).
export const IMMUTABLE = 'public, max-age=31536000, immutable';

// A 404 that nobody keeps, for a path whose file isn't there: a copy kept
// would stand in for the file if a later build has it.
export const notFound = () => new Response('Not found', {status: 404, headers: {'cache-control': 'no-store'}});
