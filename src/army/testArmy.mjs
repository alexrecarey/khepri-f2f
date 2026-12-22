// The test fixture: army.json as committed, a frozen copy of the Army data
// that changes only on purpose (yarn fetch-army --fixture). The app's data is
// built from a snapshot of the Army at build time (vite.config.js); a test
// never depends on what the live data is. One loader, typed, instead of
// the same JSON.parse(readFileSync(...)) line in every test file.
import {readFileSync} from 'node:fs';

/** @type {import('../types.js').Army} */
export const army = JSON.parse(readFileSync(new URL('./army.json', import.meta.url), 'utf8'));

/**
 * The first unit whose ISC starts with `isc` (a unit the tests know is in the data).
 * @param {string} isc
 */
export const unitByIsc = (isc) => /** @type {import('../types.js').UnitRow} */ (army.units.find((u) => u.isc.startsWith(isc)));
