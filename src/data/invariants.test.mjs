// armyInvariants, the one entry point fetch-army (and the updater Worker)
// call: it runs every check. Each check's own test, with the rule it guards,
// runs it on the committed army.json and on a broken copy.
// Run with: yarn test:js
import test from 'node:test';
import assert from 'node:assert/strict';
import * as armyChecks from '../army/invariants.js';
import * as rulesChecks from '../rules/invariants.js';
import {validateArmy} from '../rules/validateArmy.js';
import * as dataChecks from './invariants.js';
import {army} from '../army/testArmy.mjs';

test('armyInvariants runs every check: each ...Problems of army/, rules/ and data/, and validateArmy', () => {
  const exported = [armyChecks, rulesChecks, dataChecks].flatMap((m) => Object.entries(m))
    .filter(([name]) => name.endsWith('Problems')).map(([, check]) => check);
  assert.deepEqual(new Set(dataChecks.CHECKS), new Set([validateArmy, ...exported]));
  assert.equal(dataChecks.CHECKS.length, exported.length + 1, 'each check once');
});

test('armyInvariants: a release with an unknown ammo and a crest that is no slug gives both problems, unknown values first', () => {
  const weapons = {...army.weapons, 1: army.weapons[1].map((r) => ({...r, ammo: ['Nanotech']}))};
  // The Alguacil and the Fusilier are the other side of two checks: a release keeps them.
  const units = army.units.filter((u) => u.id === 1 || u.id === 296).map((u) => (u.id === 1 ? {...u, crest: 'Unit 1'} : u));
  const release = {...army, weapons, units};
  const unknown = validateArmy(release);
  assert.ok(unknown.some((p) => p.startsWith('ammunition "Nanotech"')), unknown.join('\n'));
  assert.deepEqual(dataChecks.armyInvariants(release), [...unknown, 'Fusiliers: crest "Unit 1" is not a slug in CB\'s file-name form']);
});
