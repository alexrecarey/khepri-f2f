// Everything the matchup screens show that isn't in the state document,
// derived from its matchup slice and the army data: each side's trooper and
// weapon list, the calculator inputs, and "How the dice were built".
// Pure, in two passes so a language change re-derives nothing:
// matchupCore(army, matchup) applies the rules (its text is message
// descriptors, i18n/message.js); renderMatchup(core, t) puts it in the
// player's language. matchupView composes them; useMatchupView.js memoises
// each pass for React.
import {extraLoadoutName, shortIsc, unitTag} from '../army/names.js';
import {isCommsAttack, isPseudo, rolledBsAttack} from '../army/weapons.js';
import {fullParams} from '../engine/params.js';
import {defaultWeapon, sortWeapons} from '../rules/defaultWeapon.js';
import {buildLedger, renderDerived} from '../rules/ledger.js';
import {deriveInputs} from '../rules/matchup.js';
import {
  bangbombHelps, firewallMod, hackedHelps, hasNoCover, immAHelps, surpriseAttackOffered, targetedHelps, targetedResetHelps,
} from '../rules/modifiers.js';
import {attackerInZoc, fireteamChipHelps, fireteamNamed, noLofChoices, noLofHelps, withNoLofPick} from '../rules/noLof.js';
import {RANGE_BANDS, rangeModFor} from '../rules/ranges.js';
import {outOfFireteam, suppressiveFireChoices, suppressiveFireHelps, withSuppressiveFire} from '../rules/suppressiveFire.js';
import {visibility} from '../rules/visibility.js';
import {berserkHelps, berserkMod, ccAllies, ccAlliesMax, isCcAttack} from '../rules/closeCombat.js';
import {supportwareChips, supportwareInUse} from '../rules/supportware.js';
import {resolveSelection, withWeapon} from '../rules/trooper.js';
import {modeLabels, orderModes} from '../rules/weaponModes.js';
import {woundStates} from '../rules/woundStates.js';
import {winState} from '../rules/smoke.js';
import {ROLE} from './schema.js';
import {crestOf} from '../army/crests.js';
import {vanillaOf} from '../army/factions.js';
import {tEn} from '../i18n/index.js';
import {render} from '../i18n/message.js';

// A side resolved with the weapon it rolls: its own pick, else the default
// for its role, picked from the lists the one resolution built. `sel` carries
// that key (the default is derived here, never written to the document).
/** @typedef {import('../types.js').Army} Army */
/** @typedef {import('../types.js').Side} Side */
/** @typedef {import('../types.js').ResolvedSide} ResolvedSide */
/** @typedef {import('../types.js').Choice} Choice */
/** @typedef {import('../types.js').WeaponGroup} WeaponGroup */
/** @typedef {import('../types.js').SideView} SideView */
/** @typedef {import('../types.js').MatchupCore} MatchupCore */
/** A side as resolveSide returns it: the selection with its weapon key, and the trooper.
 * @typedef {{sel: import('../types.js').Selection, resolved: ResolvedSide | null}} Resolution */

/**
 * @param {Army | null} army
 * @param {import('../types.js').Selection} sel
 * @param {Side} side
 * @returns {Resolution}
 */
function resolveSide(army, sel, side) {
  const resolved = resolveSelection(army, sel, side);
  if (sel.weaponKey) return {sel, resolved};
  const key = resolved?.option && resolved.profile ? defaultWeapon(resolved.weapons, ROLE[side])?.key ?? 'dodge' : null;
  // A key means a resolved side with a loadout.
  return {sel: {...sel, weaponKey: key}, resolved: key ? withWeapon(/** @type {ResolvedSide} */ (resolved), key) : resolved};
}

// What limits the reactive's choices, if anything: No LoF (it can't shoot, so
// it wins over Suppressive Fire), Suppressive Fire (only its weapons with the
// Trait). In Suppressive Fire it is out of its Fireteam, so a team of 5
// doesn't lift No LoF.
/**
 * @param {ResolvedSide | null} resolved
 * @param {ResolvedSide | null} other
 * @param {boolean} reactive
 * @param {boolean} inZoc
 */
function limits(resolved, other, reactive, inZoc) {
  return {
    noLof: noLofChoices(outOfFireteam(resolved, other?.weapon, reactive), other?.weapon, reactive, inZoc),
    suppressiveFire: suppressiveFireChoices(resolved, other?.weapon, reactive),
  };
}

// The reactive with the pick No LoF leaves it (rules/noLof.js) or, in
// Suppressive Fire, its weapon in SF Mode (rules/suppressiveFire.js), its
// key in `sel` too, like a default weapon.
/**
 * @param {Resolution} resolution
 * @param {ResolvedSide | null} other
 * @param {boolean} inZoc
 * @returns {Resolution}
 */
function reactiveSide({sel, resolved}, other, inZoc) {
  const solo = outOfFireteam(resolved, other?.weapon, true);
  const r = limits(solo, other, true, inZoc).noLof ? withNoLofPick(solo, other?.weapon, inZoc) : withSuppressiveFire(solo, other?.weapon);
  return r === resolved ? {sel, resolved} : {sel: {...sel, weaponKey: r?.weapon?.key ?? sel.weaponKey}, resolved: r};
}

// The group with what can't be picked marked: all of it (`off`), or some of
// its fire modes (`offModes`).
/**
 * @param {WeaponGroup} g
 * @param {(w: Choice) => boolean} allowed
 * @returns {WeaponGroup}
 */
function markOff(g, allowed) {
  const all = g.modes ?? [g.w];
  const off = all.filter((w) => !allowed(w));
  if (off.length === 0) return g;
  return off.length === all.length ? {...g, off: true} : {...g, offModes: off.map((w) => w.key)};
}

// The picked Dodge's own toggles, in button order, where they apply: each
// a key of the side's selection and whether it is on.
/**
 * @param {ResolvedSide | null} resolved
 * @returns {import('../types.js').DodgeToggle[]}
 */
const dodgeToggles = (resolved) => [
  bangbombHelps(resolved) && {key: /** @type {const} */ ('bangbomb'), on: Boolean(resolved?.bangbomb)},
  immAHelps(resolved) && {key: /** @type {const} */ ('immA'), on: Boolean(resolved?.immA)},
].filter((x) => x !== false);

// Weapon buttons in list order, a weapon's fire modes gathered into one group
// (a CC Mode joins its weapon's BS Mode: Vorpal, Kobra Pistol) and put in
// their order for the side's role:
//   [{key, id, name, w, modes?, labels?}]  modes / labels only for a weapon
//   with several fire modes (labels: modeLabels, descriptors until rendered).
/**
 * @param {Choice[]} list
 * @param {'active' | 'reactive'} role
 * @returns {WeaponGroup[]}
 */
function weaponGroups(list, role) {
  /** @type {WeaponGroup[]} */
  const groups = [];
  for (const w of list) {
    const same = w.mode && !isPseudo(w) ? groups.find((g) => g.id === w.id && g.name === w.name) : null;
    if (same) {
      // A group with a mode is a weapon's (isPseudo above), as is `w`.
      same.modes ??= [/** @type {import('../types.js').WeaponEntry} */ (same.w)];
      same.modes.push(/** @type {import('../types.js').WeaponEntry} */ (w));
    } else {
      groups.push({key: w.key, id: w.id, name: w.name, w});
    }
  }
  for (const g of groups) {
    if (!g.modes) continue;
    g.modes = orderModes(g.modes, role, sortWeapons);
    g.labels = modeLabels(g.modes);
  }
  return groups;
}

// A side's Range MOD at a band: null out of range, undefined when it has no
// range bands (nothing picked, Dodge, No ARO, Direct Template, CC Attack,
// Hacking Program). A Smoke throw has them, like a shot.
/**
 * @param {ResolvedSide | null} resolved
 * @param {number} to
 */
function bandMod(resolved, to) {
  const w = resolved?.weapon;
  if (!rolledBsAttack(w)) return undefined;
  // A weapon means a resolved side.
  return rangeModFor(w.row, to, /** @type {ResolvedSide} */ (resolved).traits);
}

// What a side card shows besides the selection: weapon buttons, which chips
// apply, the trooper's names. The side is resolveSide's result; `other` is
// the other side's resolution, for what follows both picks. With no army (`resolved`
// null) it is the empty side, so this is the one place that builds the fields
// (types.js SideView).
// Language-free: renderMatchup words the mode labels and the Team-Ops options.
/**
 * @param {Army | null} army
 * @param {Side} side
 * @param {Resolution} resolution
 * @param {ResolvedSide | null} other
 * @param {boolean} inZoc the other side attacks from inside this side's ZoC
 * @returns {SideView}
 */
function sideView(army, side, {sel, resolved}, other, inZoc) {
  const weapons = resolved?.weapons ?? [];
  const ccWeapons = resolved?.ccWeapons ?? [];
  const programs = resolved?.programs ?? [];
  const cc = isCcAttack(resolved);
  // Reset and Zero Pain are buttons only against a Comms Attack (or once picked).
  const hacked = isCommsAttack(other?.weapon?.row);
  const pseudo = (resolved?.pseudo ?? []).filter((w) => w.kind !== 'reset' || hacked || sel.weaponKey === w.key);
  // Team-Ops: the unit's chart and TacBall options (teamOps means it has them, rules/trooper.js).
  const upgrades = resolved?.teamOps ? resolved.unit.upgrades : null;
  const vanilla = resolved ? vanillaOf(army, resolved.factionId) : null;
  // No LoF on the reactive: the buttons for what it can't declare are off.
  // Suppressive Fire: those for what would cancel the State.
  const only = limits(resolved, other, side === 'B', inZoc);
  /** @param {Choice} w */
  const allowed = (w) => (only.noLof ? /** @type {string[]} */ (only.noLof).includes(w.kind) : !only.suppressiveFire || only.suppressiveFire.includes(w.key));
  return {
    sel, resolved, weapons, ccWeapons, programs, pseudo,
    // CC weapons and Hacking Programs are weapons like any other, after the BS ones.
    groups: weaponGroups([...weapons, ...ccWeapons, ...programs, ...pseudo], ROLE[side])
      .map((g) => markOff(g, allowed)),
    cc,
    // A side CC attacking may count allies in contact, as many as fit around
    // the other side's base.
    ccAlliesMax: cc ? ccAlliesMax(other) : 0,
    // The allies the CC Attack counts: the chosen number, held to what fits.
    ccAllies: cc ? ccAllies(resolved, other) : 0,
    // No Cover: cover does nothing for it, so no Cover chip.
    noCover: hasNoCover(resolved),
    // The Cover chip is on, unless the side sits in its Foxhole (its cover).
    coverOn: Boolean(sel.inCover) && !resolved?.sapper,
    hacked,
    // Hacked, the trooper's own Firewall can't be switched off.
    firewallRequired: firewallMod(resolved?.traits) !== 0,
    // Situation chips that follow the pick: Hacked for a Reset, IMM-A for a
    // Dodge, Bangbomb for one who has it. Targeted: while the other side's
    // shot or program gains from it, or this side Resets (-3 to it). No LoF:
    // in ARO against a shot or template, or on a Dodge it changes.
    // Fireteam, only while the pick gets a bonus from it, or its Sixth Sense
    // would lift No LoF.
    fireteamChip: fireteamChipHelps(resolved, other?.weapon, side === 'B', inZoc),
    // The saved roll and the share card name the team only when it does something for the pick.
    fireteamNamed: fireteamNamed(resolved, other?.weapon, side === 'B', inZoc),
    targetedChip: targetedHelps(other) || targetedResetHelps(resolved),
    hackedChip: hackedHelps(resolved),
    noLofChip: noLofHelps(resolved, other?.weapon, side === 'B', inZoc),
    // Suppressive Fire: on the reactive with a weapon that has the Trait.
    suppressiveFireChip: suppressiveFireHelps(resolved, other?.weapon, side === 'B'),
    dodgeToggles: dodgeToggles(resolved),
    // Surprise Attack's MOD, offered only on the active side.
    surprise: surpriseAttackOffered(resolved, side === 'A'),
    // Berserk's MOD, offered only on the active side (a Long Skill) while it
    // has a CC weapon picked; null otherwise.
    berserk: resolved && berserkHelps(resolved, side === 'A') ? {mod: berserkMod(resolved.traits)} : null,
    // Supportware an EVO hacker of its army can run on it (a REM), each only
    // while it can change the pick: Assisted Fire for a BS Attack, Enhanced
    // Reaction for one in ARO.
    supportware: supportwareChips(resolved, side),
    supportwareOn: supportwareInUse(resolved, side),
    // Team-Ops: the chart and TacBall options, by label (the Army's, in
    // inches: renderMatchup puts them in the language's unit), for their chips.
    // teamOps: the unit has upgrades (rules/trooper.js). A unit means a
    // resolved side and an army.
    teamOps: upgrades ? {chart: (upgrades.chart ?? []).map((u) => u.label), ball: (upgrades.ball ?? []).map((u) => u.label)} : null,
    faction: vanilla == null ? null : army?.factions[vanilla]?.name ?? null,
    // The vanilla faction id (its crest stands in for a missing unit crest)
    // and the unit crest's slug (src/army/crests.js).
    vanilla,
    crest: resolved ? crestOf(resolved.unit, resolved.profile) : null,
    short: resolved ? shortIsc(resolved.unit.isc) : null,
    loadout: resolved ? extraLoadoutName(resolved.option?.name, resolved.unit.isc) : null,
  };
}

/**
 * A matchup to view: rangeCmB and the zones may be left out (tests, the
 * share card's setup), which reads as one distance and no zones.
 * @typedef {Pick<import('../types.js').Matchup, 'A' | 'B' | 'rangeCm'> & Partial<import('../types.js').Matchup>} MatchupInput
 */

// The reactive's own distance, or null while both share rangeCm.
/** @param {MatchupInput} matchup */
const rangeCmB = (matchup) => matchup.rangeCmB ?? null;

/**
 * The rules applied to the matchup, with no language in it: what
 * renderMatchup words. Memoised on (army, matchup) alone (useMatchupView.js).
 * @param {Army | null} army
 * @param {MatchupInput} matchup
 * @returns {MatchupCore}
 */
export function matchupCore(army, matchup) {
  const zones = {smoke: Boolean(matchup.smoke), whiteNoise: Boolean(matchup.whiteNoise)};
  const hasSelection = Boolean(matchup.A.unitId || matchup.B.unitId);
  // Each side resolved once; the views need both, for what follows the other
  // side's pick.
  const zoc = {A: attackerInZoc('A', matchup.rangeCm, rangeCmB(matchup)), B: attackerInZoc('B', matchup.rangeCm, rangeCmB(matchup))};
  const a = resolveSide(army, matchup.A, 'A');
  const b = reactiveSide(resolveSide(army, matchup.B, 'B'), a.resolved, zoc.B);
  const A = sideView(army, 'A', a, b.resolved, zoc.A);
  const B = sideView(army, 'B', b, a.resolved, zoc.B);
  if (!army) {
    return {ready: false, rangeCm: matchup.rangeCm, rangeCmB: rangeCmB(matchup), zones, A, B,
      derived: null, params: null, ledger: null, bands: RANGE_BANDS.map((b) => ({to: b.to})), hasSelection, complete: false, targets: null};
  }
  const derived = deriveInputs({active: A.resolved, reactive: B.resolved, rangeCm: matchup.rangeCm, rangeCmB: rangeCmB(matchup), zones});
  // Both sides fully chosen (unit through weapon) and the matchup is valid.
  const complete = Boolean(A.resolved?.weapon && B.resolved?.weapon && derived?.ok);
  const params = derived?.ok ? fullParams(derived.inputs) : null;
  // "How the dice were built", but for the ledger itself and the notes,
  // which renderMatchup adds in the player's language.
  // Complete: both sides resolved.
  const ledger = complete ? {
    names: {A: shortIsc(/** @type {ResolvedSide} */ (A.resolved).unit.isc), B: shortIsc(/** @type {ResolvedSide} */ (B.resolved).unit.isc)},
    tags: {A: unitTag(/** @type {ResolvedSide} */ (A.resolved).unit, /** @type {ResolvedSide} */ (A.resolved).option), B: unitTag(/** @type {ResolvedSide} */ (B.resolved).unit, /** @type {ResolvedSide} */ (B.resolved).option)},
    // As the side cards name them: "Squalos Mk-II · CRABBOT" for a Peripheral.
    labels: {A: [A.short, A.loadout].filter(Boolean).join(' · '), B: [B.short, B.loadout].filter(Boolean).join(' · ')},
    weapons: {A: /** @type {ResolvedSide} */ (A.resolved).weapon?.name, B: /** @type {ResolvedSide} */ (B.resolved).weapon?.name},
  } : null;
  // The states each side's hits push its target through. The active side's
  // results are what it does to the reactive trooper, so they follow B's
  // states (and the other way round).
  // A Jammer's failed save is Isolated, a Flash Pulse's Stunned, not a wound
  // (rules/smoke.js winState).
  /**
   * @param {ResolvedSide | null} target
   * @param {boolean} shock
   * @param {ResolvedSide | null} attacker
   */
  const statesOf = (target, shock, attacker) => (target?.profile
    ? woundStates(target.profile, target.traits, {shock, ...winState(attacker, Boolean(/** @type {import('../types.js').Params} */ (params).unopposed))}) : null);
  const targets = complete
    ? {active: statesOf(B.resolved, /** @type {import('../types.js').Params} */ (params).shockA, A.resolved), reactive: statesOf(A.resolved, /** @type {import('../types.js').Params} */ (params).shockB, B.resolved)} : null;
  // Each band's Range MOD per side, for the range selector's stripes.
  const bands = RANGE_BANDS.map((b) => ({to: b.to, A: bandMod(A.resolved, b.to), B: bandMod(B.resolved, b.to)}));
  // What Smoke / White Noise do to each side, for the range selector.
  const vis = visibility(A.resolved, B.resolved, zones);
  // Both in close combat: the distance plays no part.
  const rangeUnused = isCcAttack(A.resolved) && isCcAttack(B.resolved);
  return {ready: true, rangeUnused, A, B, rangeCm: matchup.rangeCm, rangeCmB: rangeCmB(matchup), zones, vis, derived, params, ledger, bands, hasSelection, complete, targets};
}

/**
 * The core in t's language: every descriptor rendered (ledger lines and
 * notes, zone lines, wound states, mode labels), the Team-Ops labels in its
 * unit. `derived` stays the core's: the rules' output, descriptors and all.
 * t: the player's translator (src/i18n), with the army's terms.
 * @param {MatchupCore} core
 * @param {import('../types.js').Translator} [t]
 * @returns {import('../types.js').MatchupView}
 */
export function renderMatchup(core, t = tEn) {
  // Not ready: nothing to render, and its ledger is null either way.
  if (!core.ready) return /** @type {import('../types.js').MatchupView} */ (core);
  /**
   * @overload
   * @param {import('../types.js').Message} m
   * @returns {string}
   */
  /**
   * @overload
   * @param {import('../types.js').Message | null} m
   * @returns {string | null}
   */
  /** @param {import('../types.js').Message | null} m */
  const say = (m) => render(t, m);
  /** @param {SideView} x */
  const side = (x) => ({
    ...x,
    groups: x.groups.map((g) => (g.labels ? {...g, labels: new Map([...g.labels].map(([k, m]) => [k, say(m)]))} : g)),
    teamOps: x.teamOps && {chart: x.teamOps.chart.map(t.inchText), ball: x.teamOps.ball.map(t.inchText)},
  });
  const A = side(core.A);
  const B = side(core.B);
  // The derivation in t's language feeds the ledger and its notes; the view
  // keeps the core's own `derived` (descriptors), one shape under one name.
  // A ready core has derived and vis; rendered notes are strings.
  const rendered = renderDerived(/** @type {import('../types.js').Derived} */ (core.derived), t);
  const ledger = core.ledger && {
    ledger: buildLedger({active: A.resolved, reactive: B.resolved, derived: rendered, t}),
    ...core.ledger,
    notes: [...rendered.warnings, ...rendered.notes],
  };
  /** @param {import('../types.js').VisSide} v */
  const zoneLines = (v) => ({...v, lines: v.lines.map((l) => ({...l, label: say(l.label), ignoredBy: say(l.ignoredBy)}))});
  const vis = {A: zoneLines(/** @type {import('../types.js').Visibility} */ (core.vis).A), B: zoneLines(/** @type {import('../types.js').Visibility} */ (core.vis).B)};
  /** @param {import('../types.js').WoundStep[] | null} list */
  const states = (list) => list && list.map((s) => ({...s, label: say(s.label)}));
  const targets = core.targets && {active: states(core.targets.active), reactive: states(core.targets.reactive)};
  return {...core, A, B, ledger, vis, targets};
}

/**
 * t: the language of every label and note (src/i18n), with the army's terms.
 * @param {Army | null} army
 * @param {MatchupInput} matchup
 * @param {import('../types.js').Translator} [t]
 * @returns {import('../types.js').MatchupView}
 */
export const matchupView = (army, matchup, t = tEn) => renderMatchup(matchupCore(army, matchup), t);
