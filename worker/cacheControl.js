// The Cache-Control of what never changes under its URL, so caches may keep
// it for good: a link preview's image (preview.js), an older army version's
// file (armyFiles.js).
export const IMMUTABLE = 'public, max-age=31536000, immutable';
