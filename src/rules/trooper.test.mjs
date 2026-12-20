// A side resolved from a selection (rules/trooper.js resolveSelection),
// swept over the committed army data.
// Run with: yarn test:js
import test from 'node:test';
import assert from 'node:assert/strict';
import {army} from '../army/testArmy.mjs';
import {resolveSelection, trooperCcWeapons, trooperWeapons} from './trooper.js';

/** @typedef {import('../types.js').Trooper} Trooper */

// Every loadout, with no upgrade and with each chart upgrade: the BS and CC
// lists the side card shows are the loadout's, mode-labelled over both
// lists (a Kobra Pistol's CC Mode is "CC" in the CC list), with the skills
// of the traits it resolved to.
test('resolveSelection: the BS and CC lists of every loadout are trooperWeapons and trooperCcWeapons', () => {
  let loadouts = 0;
  for (const u of army.units) {
    const upgrades = [null, ...(u.upgrades?.chart ?? []).map((_, i) => i)];
    for (const [f, {groups}] of Object.entries(u.byFaction)) {
      for (const g of groups) {
        for (const p of g.profiles) {
          for (const o of g.options) {
            for (const upgrade of upgrades) {
              const sel = {unitId: u.id, factionId: Number(f), groupId: g.id, profileId: p.id, optionId: o.id, upgrade};
              const r = /** @type {Trooper} */ (resolveSelection(army, sel));
              const at = `${u.isc} ${p.name} (option ${o.id}, upgrade ${upgrade})`;
              // Resolved from one of the group's options, so it has one.
              const option = /** @type {import('../types.js').OptionRow} */ (r.option);
              assert.deepEqual(r.weapons, trooperWeapons(option, army.weapons, r.traits), at);
              assert.deepEqual(r.ccWeapons, trooperCcWeapons(option, army.weapons, r.traits), at);
              loadouts++;
            }
          }
        }
      }
    }
  }
  assert.ok(loadouts > 1000, `${loadouts} loadouts`);
});
