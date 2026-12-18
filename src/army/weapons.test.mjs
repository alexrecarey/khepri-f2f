// Run with: yarn test:js
// Weapon entries over the whole committed army.json: each carries one `kind`
// (WEAPON_KINDS), set where it is built; a loadout's ammo extra tags its row.
import test from 'node:test';
import assert from 'node:assert/strict';
import {trooperPrograms} from './hacking.js';
import {effectiveTraits} from './traits.js';
import {WEAPON_KINDS, bsWeapons, ccWeapons, isPseudo, isTemplate, parseWeaponMods, rolls} from './weapons.js';
import {pseudoWeapons} from '../rules/trooper.js';
import {army} from './testArmy.mjs';


test('every entry has a kind in WEAPON_KINDS; template iff a Direct Template, cc / program / pseudo by list', () => {
  const seen = new Set();
  const check = (w, allowed) => {
    assert.ok(WEAPON_KINDS.includes(w.kind), `${w.key}: kind ${w.kind}`);
    assert.ok(allowed.includes(w.kind), `${w.key}: ${w.kind} not in ${allowed}`);
    assert.equal(w.kind === 'template', isTemplate(w.row), `${w.key}: template iff Direct Template`);
    assert.equal('pseudo' in w || 'cc' in w || 'hacking' in w, false, `${w.key}: the old flags are gone`);
    seen.add(w.kind);
  };
  for (const u of army.units) {
    for (const {groups} of Object.values(u.byFaction)) {
      for (const g of groups) {
        for (const o of g.options) {
          const traits = effectiveTraits(g.profiles[0], o);
          for (const w of bsWeapons(o, army.weapons)) check(w, ['bs', 'smoke', 'template']);
          for (const w of ccWeapons(o, army.weapons)) check(w, ['cc']);
          for (const w of trooperPrograms(traits, army.lang)) check(w, ['program']);
          for (const w of pseudoWeapons(traits, 'B')) check(w, ['dodge', 'reset', 'none']);
        }
      }
    }
  }
  assert.deepEqual([...seen].sort(), [...WEAPON_KINDS].sort(), 'the army exercises every kind');
});

test('isPseudo and rolls split the kinds', () => {
  assert.deepEqual(WEAPON_KINDS.filter((kind) => isPseudo(/** @type {import('../types.js').Choice} */ ({kind}))), ['dodge', 'reset', 'none']);
  assert.deepEqual(WEAPON_KINDS.filter((kind) => rolls(/** @type {import('../types.js').Choice} */ ({kind}))), ['bs', 'smoke', 'cc', 'program', 'dodge', 'reset']);
  assert.equal(isPseudo(undefined), false);
  assert.equal(rolls(null), false);
});

/**
 * The loadout's weapon `id` with `extra`, as fired.
 * @param {number} id
 * @param {string[] | null} extra
 */
const fired = (id, extra) => bsWeapons(/** @type {import('../types.js').OptionRow} */ ({weapons: [{id, name: '', extra}]}), army.weapons)[0];

test('a loadout ammo extra tags the row with its ammo; the row keeps the chart\'s name', () => {
  // Thunderbolt 207, Combi Rifle 33.
  const tag = (id, extra) => [fired(id, extra).row.name, fired(id, extra).row.loadoutAmmo];
  assert.deepEqual(tag(207, ['AP']), ['Thunderbolt', 'AP']);
  assert.deepEqual(tag(33, ['AP', '+1B']), ['Combi Rifle', 'AP']);
  assert.deepEqual(tag(33, ['T2']), ['Combi Rifle', 'T2']);
  assert.deepEqual(tag(33, ['Shock']), ['Combi Rifle', 'Shock']);
  assert.deepEqual(tag(33, ['Viral']), ['Combi Rifle', 'Viral']);
  assert.deepEqual(tag(207, null), ['Thunderbolt', undefined]);
  assert.deepEqual(tag(207, ['+1B']), ['Thunderbolt', undefined]);
});

test('a row that fires the extra\'s ammo already is not tagged, nor changed', () => {
  // AP Rifle 32, T2 Rifle 42, Shock Marksman Rifle 155, Viral Combi Rifle 83:
  // the chart's row, as it is.
  for (const [id, extra] of /** @type {[number, string][]} */ ([[32, 'AP'], [42, 'T2'], [155, 'Shock'], [83, 'Viral']])) {
    assert.deepEqual(fired(id, [extra]).row, army.weapons[id][0], `${id} ${extra}`);
  }
});

test('army: a loadout weapon has one ammo extra at most', () => {
  // row.loadoutAmmo is one ammo: a weapon with two would lose one from its name.
  const isAmmo = (x) => {
    const mods = parseWeaponMods([x]);
    return mods.forceAP || mods.ammo !== null;
  };
  let seen = 0;
  for (const u of army.units) {
    // Loadouts, and the weapons Team-Ops upgrades add to them.
    const upgrades = [...(u.upgrades?.chart ?? []), ...(u.upgrades?.ball ?? [])].flatMap((i) => i.attrs.filter((a) => a.type === 'weapon'));
    const options = Object.values(u.byFaction).flatMap((e) => e.groups.flatMap((g) => g.options));
    for (const w of [...options.flatMap((o) => o.weapons), ...upgrades]) {
      const n = (w.extra ?? []).filter(isAmmo).length;
      assert.ok(n <= 1, `${u.isc}: ${w.name} ${w.extra}`);
      seen += n;
    }
  }
  assert.ok(seen > 50, `only ${seen} ammo extras`);
});
