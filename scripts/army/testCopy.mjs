// The test copy: one more version of the army data, which only previews
// and the dev server list (scripts/army/source.mjs), so that choosing a
// version can be tried before R2 holds a second snapshot (the
// army-versions plan's V8 a, Alex, 2026-12-25). It is the live data with
// two changes a tester can look for, TEST_COPY: one sectorial gone, with
// the units no other army fields, and one unit's BS raised.
// It is made from the live version's files as the build built them, not
// built again from a snapshot, and from there goes the way of an older
// version (scripts/army/versions.mjs): split, indexed, written under
// dist/army/test-copy/, served by the Worker, and listed, flagged
// `testCopy` so that nothing takes it for a release. The checks a
// snapshot must pass aren't run on it again (4.5 s a build): live passed
// them, and testCopy.test.mjs runs them on the fixture's copy.

// Its id: never a snapshot's (SNAPSHOT_ID), so never a real version's.
export const TEST_COPY_ID = 'test-copy';
// What it changes, by id: Shock Army of Acontecimento (PanOceania) is gone,
// with the 7 units only it fields; the Fusiliers' BS is 3 higher (12 to
// 15) in every army that fields them.
export const TEST_COPY = {sectorial: 102, unit: 1, bs: 3};

/**
 * The copy's files, from the live version's (buildArmy armyFiles):
 * army.json changed as TEST_COPY says, and each other language's names
 * as they are (army/localize.js withNames reads only the names of what the
 * army has). Throws when the army has no such sectorial, or no such unit
 * outside it: a release that renumbered them.
 * @param {Record<string, string>} files
 * @returns {Record<string, string>}
 */
export function testCopyFiles(files) {
  const {sectorial, unit, bs} = TEST_COPY;
  /** @type {import('../../src/types.js').Army} */
  const army = JSON.parse(files['army.json']);
  const changed = army.units.find((u) => u.id === unit);
  if (!army.factions[sectorial] || !changed?.inFactions.some((id) => id !== sectorial)) {
    throw new Error(`The test copy has no faction ${sectorial} to leave out, or no unit ${unit} outside it: pick others in scripts/army/testCopy.mjs`);
  }
  const {[sectorial]: _gone, ...factions} = army.factions;
  const units = army.units.flatMap((u) => {
    const inFactions = u.inFactions.filter((id) => id !== sectorial);
    if (inFactions.length === 0) return [];
    const {[sectorial]: _left, ...byFaction} = u.byFaction;
    return [{...u, inFactions, byFaction: u === changed ? withBs(byFaction, bs) : byFaction}];
  });
  return {...files, 'army.json': JSON.stringify({...army, factions, units})};
}

/**
 * A unit's entries with every profile's BS `by` higher.
 * @param {import('../../src/types.js').UnitRow['byFaction']} byFaction
 * @param {number} by
 */
const withBs = (byFaction, by) => Object.fromEntries(Object.entries(byFaction).map(([id, entry]) => [id, {
  ...entry,
  groups: entry.groups.map((group) => ({...group, profiles: group.profiles.map((p) => ({...p, bs: p.bs + by}))})),
}]));

/**
 * The test copy as a version to build: the live one's date, its files made
 * from the live one's.
 * @param {{date: string}} live
 * @param {() => Promise<Record<string, string>>} liveFiles the live version's files, as the build built them
 * @returns {import('./source.mjs').OpenVersion}
 */
export const testCopy = (live, liveFiles) => ({
  id: TEST_COPY_ID,
  date: live.date,
  files: async () => testCopyFiles(await liveFiles()),
});
