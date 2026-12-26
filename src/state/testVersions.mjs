// A build's army data versions for the tests that need a list but not
// several versions (url.js urlFromState, sync.js): the Latest alone, as a
// build with no older version has it, so no address carries a version.

/** @type {import('./armyVersion.js').Versions} */
export const ONE_VERSION = [{id: 'fixture', date: '2026-12-17', time: '15:56', version: '7.26351.308'}];
