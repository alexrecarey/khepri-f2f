// Run with: yarn test:js
// Weapon entries over the whole committed army.json: each carries one `kind`
// (WEAPON_KINDS), set where it is built; a loadout's ammo extra tags its row.
import test from 'node:test';
import assert from 'node:assert/strict';
import {trooperPrograms} from './hacking.js';
import {effectiveTraits} from './traits.js';
import {WEAPON_KINDS, bsWeapons, ccWeapons, isPseudo, isTemplate, parseWeaponMods, rolls} from './weapons.js';
import {weaponName} from './names.js';
import {pseudoWeapons} from '../rules/trooper.js';
import {withModeLabels} from '../rules/weaponModes.js';
import {weaponTable} from '../rules/testFixtures.mjs';
import {army} from './testArmy.mjs';
import {tEn} from '../i18n/index.js';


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

// Weapons with one mode that fires the extra's ammo already and one that
// doesn't (no loadout has one today): T2, Shock (a MULTI Rifle) and Viral. The weapon is tagged in every mode; the mode that fires the ammo is
// only tagged, the other gets the ammo.
test('a mode that fires the extra\'s ammo already is only tagged; the weapon\'s other modes get the ammo', () => {
  const RANGES = [{to: 40, mod: 3}];
  const X = weaponTable({
    1: [
      {name: 'Test Rifle', mode: 'T2 Mode', ammo: 'T2', burst: 3, dmg: 7, saving: 'ARM', saves: '1', props: [], ranges: RANGES},
      {name: 'Test Rifle', mode: 'Hit Mode', ammo: 'N', burst: 3, dmg: 7, saving: 'ARM', saves: '1', props: [], ranges: RANGES},
    ],
    2: [
      {name: 'MULTI Rifle', mode: 'AP Mode', ammo: 'AP', burst: 3, dmg: 7, saving: 'ARM/2', saves: '1', props: [], ranges: RANGES},
      {name: 'MULTI Rifle', mode: 'Shock Mode', ammo: 'Shock', burst: 3, dmg: 7, saving: 'ARM', saves: '1', props: [], ranges: RANGES},
    ],
    3: [
      {name: 'Test Rifle', mode: 'Viral Mode', ammo: 'N', burst: 3, dmg: 7, saving: 'BTS', saves: '1', props: ['Bioweapon (DA+SHOCK)'], ranges: RANGES},
      {name: 'Test Rifle', mode: 'Hit Mode', ammo: 'N', burst: 3, dmg: 7, saving: 'ARM', saves: '1', props: ['Suppressive Fire'], ranges: RANGES},
    ],
  });
  /** @param {number} id @param {string} extra */
  // Labelled as a side's are (rules/weaponModes.js withModeLabels): each mode is named as its button says it.
  const modes = (id, extra) => withModeLabels([bsWeapons(/** @type {import('../types.js').OptionRow} */ ({weapons: [{id, name: '', extra: [extra]}]}), X)])[0];
  /** @param {number} id @param {string} mode */
  const chart = (id, mode) => X[id].find((r) => r.mode === mode);

  const t2 = modes(1, 'T2');
  assert.deepEqual(t2.map((w) => weaponName(w, tEn, {mode: true})), ['T2 Test Rifle (Hit)', 'T2 Test Rifle (T2)']);
  assert.deepEqual(t2.find((w) => w.mode === 'T2 Mode')?.row, {...chart(1, 'T2 Mode'), loadoutAmmo: 'T2'});
  assert.deepEqual(t2.find((w) => w.mode === 'Hit Mode')?.row.ammo, ['T2']);

  const shock = modes(2, 'Shock');
  assert.deepEqual(shock.map((w) => weaponName(w, tEn, {mode: true})), ['Shock MULTI Rifle (AP+Shock)', 'Shock MULTI Rifle (Shock)']);
  assert.deepEqual(shock.find((w) => w.mode === 'Shock Mode')?.row, {...chart(2, 'Shock Mode'), loadoutAmmo: 'Shock'});
  assert.deepEqual(shock.find((w) => w.mode === 'Shock Mode')?.row.ammo, ['Shock']);
  assert.deepEqual(shock.find((w) => w.mode === 'AP Mode')?.row.ammo, ['AP', 'Shock']);

  const viral = modes(3, 'Viral');
  assert.deepEqual(viral.map((w) => weaponName(w, tEn, {mode: true})), ['Viral Test Rifle (Hit)', 'Viral Test Rifle (Viral)']);
  assert.deepEqual(viral.find((w) => w.mode === 'Viral Mode')?.row, {...chart(3, 'Viral Mode'), loadoutAmmo: 'Viral'});
  const hit = viral.find((w) => w.mode === 'Hit Mode')?.row;
  assert.deepEqual([hit?.save, hit?.props], [{attr: 'BTS'}, ['Bioweapon (DA+SHOCK)', 'Suppressive Fire']]);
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
