// Which version of the army data the Matchup side runs on (the
// army-versions plan, Alex's answers of 2026-12-25): the one chosen in
// Settings (prefs.army), else the Latest, the first the build lists. The
// build's list (data/army.js VERSIONS) is passed in, as state/ never imports
// data/. An id the list lacks (a version a later build no longer ships, past
// V1 a's cap) reads as the Latest, and the Matchup screen says so (V7 a).
// A share link opens on the version it was made on for this visit only
// (V3 a, V4 a): its army=<id> (url.js), or the Latest when it has troopers
// and no army=, even for a player who chose an older one. That is
// linkArmy, never persisted; a Settings pick, or the notice's way back,
// drops it. The address carries army= whenever the version on screen isn't
// the Latest, so a player's own reload keeps theirs.
//
// A version is named by its date and Corvus Belli's version (V2 a), as the
// build gives them (types.js ArmyVersion), and the test copy by its flag.
// "Not the Latest", or "not the player's own", shows in Settings, About and
// as a line on the Matchup screen, with a button back to the player's own
// choice: "Use latest", or the version they chose (V7 a); a link's version
// gets that button in Settings too.
// A saved Matchup roll records the version on screen (V5 a), and its row
// names that version when it isn't the one on screen; loading the roll
// keeps the one on screen, never switches to the roll's. A link's card on
// an older version names it as the row does (worker/linkCards.js).
import {tEn} from '../i18n/index.js';
import {MODES} from './modes.js';

/** @typedef {import('../types.js').ArmyVersion} ArmyVersion */
/** @typedef {readonly [ArmyVersion, ...ArmyVersion[]]} Versions the build's, newest first */
/** @typedef {Pick<import('../types.js').AppState, 'prefs'>} ChoiceState */
/** @typedef {Pick<import('../types.js').AppState, 'prefs' | 'linkArmy'>} VisitState */
/** @typedef {import('../types.js').RollArmy} RollArmy */
/** @typedef {{label: string, action: import('../types.js').Action}} WayBack a button back to the player's own choice */
/** @typedef {import('../types.js').Translator} Translator */

// The Settings value of the Latest (a select's value is a string): the
// pref is then null.
export const LATEST = '';

// The id chosen in Settings, or null for the Latest.
/** @param {ChoiceState} state */
export const chosenId = (state) => state.prefs.army ?? null;

/**
 * Version `id` (null: the Latest), and `gone` when the list lacks it.
 * @param {string | null} id
 * @param {Versions} versions
 * @returns {{version: ArmyVersion, gone: boolean}}
 */
function versionOf(id, versions) {
  const listed = id === null ? undefined : versions.find((v) => v.id === id);
  return {version: listed ?? versions[0], gone: id !== null && !listed};
}

/**
 * The version chosen in Settings, and `gone` when it isn't listed: what
 * loads when no link says otherwise, and what the next visit loads.
 * @param {ChoiceState} state
 * @param {Versions} versions
 */
export const chosenVersion = (state, versions) => versionOf(chosenId(state), versions);

/**
 * The version that loads this visit, and `gone` when the one asked for
 * isn't listed. `link`: a link's version decides, and it isn't the one
 * chosen in Settings (a link on the version chosen changes nothing: a
 * reload's).
 * @param {VisitState} state
 * @param {Versions} versions
 * @returns {{version: ArmyVersion, gone: boolean, link: boolean}}
 */
export function armyVersion(state, versions) {
  const own = chosenVersion(state, versions);
  if (state.linkArmy === undefined) return {...own, link: false};
  const linked = versionOf(state.linkArmy, versions);
  return linked.version === own.version && !linked.gone ? {...own, link: false} : {...linked, link: true};
}

/**
 * The action that chooses a version: a Settings value (LATEST, or an id).
 * It drops a link's version: the one chosen loads.
 * @param {string} value
 * @returns {import('../types.js').Action}
 */
export const chooseArmy = (value) => ({type: 'chooseArmy', id: value === LATEST ? null : value});

// The action that drops a link's version, back to the one chosen in
// Settings, which stays as it was.
/** @type {import('../types.js').Action} */
export const USE_CHOSEN = {type: 'useChosenArmy'};

// Whether the Latest's files for the app's language load in the
// background (ui/useWarmLatest.js): a link's older version is on screen for
// a player whose own choice is the Latest. On a first visit by such a link
// this device has never fetched them (the Latest's core is precached, its
// names and trooper list aren't), so "Use latest" would fail offline with
// no way back.
/**
 * @param {VisitState} state
 * @param {Versions} versions
 */
export function warmsLatest(state, versions) {
  const {version, link} = armyVersion(state, versions);
  return link && version !== versions[0] && chosenVersion(state, versions).version === versions[0];
}

// A link's army data version, as its address carries it (url.js): the
// version on screen when it isn't the Latest. None, null, on the Latest.
/**
 * @param {VisitState} state
 * @param {Versions} versions
 * @returns {string | null}
 */
export function linkArmyId(state, versions) {
  const {version} = armyVersion(state, versions);
  return version === versions[0] ? null : version.id;
}

// "17 Dec 2026": the date of a version, YYYY-MM-DD, in t's words.
/** @param {string} date @param {Translator} t */
const dayText = (date, t) => {
  const [year, month, day] = date.split('-').map(Number);
  return t('army.date', {day, month: t('army.months').split(' ')[month - 1], year});
};

/**
 * A version's name (V2 a, Alex, 2026-12-25): "17 Dec 2026 · 7.26351.308",
 * with the time it was fetched (UTC) when another version has the same
 * date and Corvus Belli's version; the test copy's, from its flag.
 * @param {ArmyVersion} version
 * @param {Versions} versions
 * @param {Translator} [t]
 */
export function versionName(version, versions, t = tEn) {
  if (version.testCopy) return t('army.testCopy');
  const twin = versions.some((v) => v !== version && !v.testCopy && v.date === version.date && v.version === version.version);
  return t(twin ? 'army.nameAt' : 'army.name', {date: dayText(version.date, t), time: version.time, version: version.version});
}

// A version's name, "Latest (…)" for the Latest: which one is on screen.
/** @param {ArmyVersion} version @param {Versions} versions @param {Translator} t */
const shownName = (version, versions, t) => {
  const name = versionName(version, versions, t);
  return version === versions[0] ? t('army.latest', {name}) : name;
};

/**
 * What Settings shows (V1 a): null with one version, so the setting is
 * hidden and nothing changes. Else each choice, the Latest first (named by
 * the newest; it follows each release), then each older version newest
 * first, then a preview's test copy; `value`, the one chosen (LATEST when
 * none is); `note`, the line under it: what the choice does, or that the
 * one chosen is no longer listed, or that a link's version is on screen
 * this visit, which picking another replaces; and `back`, with a link's
 * version on screen, the Matchup line's way back (armyNotice), as a select
 * can't pick the option it shows. A version chosen by id that is now the
 * newest (a release rolled back onto it) is listed under its own name too
 * and stays chosen: it isn't the Latest, as it won't follow the next
 * release, and choosing the Latest unpins it.
 * @param {VisitState} state
 * @param {Versions} versions
 * @param {Translator} [t]
 * @returns {{choices: {value: string, name: string}[], value: string, note: string, back: WayBack | null} | null}
 */
export function armySetting(state, versions, t = tEn) {
  if (versions.length < 2) return null;
  const {version, gone} = chosenVersion(state, versions);
  const chosen = gone ? null : chosenId(state);
  const visit = armyVersion(state, versions);
  return {
    choices: [
      {value: LATEST, name: shownName(versions[0], versions, t)},
      ...versions.filter((v) => v !== versions[0] || v.id === chosen).map((v) => ({value: v.id, name: versionName(v, versions, t)})),
    ],
    value: chosen === null ? LATEST : version.id,
    note: visit.link ? t('settings.armyLink', {name: shownName(visit.version, versions, t)})
      : t(gone ? 'settings.armyGone' : 'settings.armyVersionHint'),
    back: visit.link ? armyNotice(state, versions, t).back : null,
  };
}

/**
 * What the Matchup screen says of the army data (V7 a). `text`: its line,
 * null when the version chosen in Settings loads and is the Latest. Else
 * the version, older or a link's (a link on the Latest, for a player who
 * chose an older one, too), or that the one asked for isn't listed and the
 * Latest loads; while an older version loads (`loading`: it is fetched,
 * which can take seconds, and the sides are empty meanwhile), that it is
 * loading. `back`: its button, back to the player's own choice: from a
 * link's version, the one chosen in Settings, by name, which stays chosen
 * (USE_CHOSEN); else the Latest, chosen (chooseArmy(LATEST)). `what`: what
 * a failed load couldn't load (ui/LoadFailed.jsx); `leave`: `back` loads
 * another version, so a failed load offers it too.
 * @param {VisitState} state
 * @param {Versions} versions
 * @param {Translator} [t]
 * @param {boolean} [loading] the version's army data is loading
 * @returns {{text: string | null, what: string, back: WayBack, leave: boolean}}
 */
export function armyNotice(state, versions, t = tEn, loading = false) {
  const {version, gone, link} = armyVersion(state, versions);
  const older = version !== versions[0];
  const name = versionName(version, versions, t);
  const target = link ? chosenVersion(state, versions).version : versions[0];
  const line = older ? (loading ? 'army.loading' : link ? 'army.fromLink' : 'army.chosen')
    : gone ? (link ? 'army.linkGone' : 'army.gone')
    : link ? 'army.fromLink' : null;
  return {
    text: line && t(line, {name: shownName(version, versions, t)}),
    what: older ? t('load.armyVersion', {name}) : t('load.armyData'),
    back: {
      label: target === versions[0] ? t('army.useLatest') : t('army.useChosen', {name: versionName(target, versions, t)}),
      action: link ? USE_CHOSEN : chooseArmy(LATEST),
    },
    leave: version !== target,
  };
}

/**
 * What About and the menu say of the army data: the version that loads,
 * a link's included, by name, and the Latest's when it isn't that one.
 * With one version, its date alone, as before a version could be chosen.
 * @param {VisitState} state
 * @param {Versions} versions
 * @param {Translator} [t]
 * @returns {{name: string, latest: string | null}}
 */
export function armyAbout(state, versions, t = tEn) {
  const {version} = armyVersion(state, versions);
  if (versions.length < 2) return {name: version.date, latest: null};
  return {name: versionName(version, versions, t), latest: version === versions[0] ? null : versionName(versions[0], versions, t)};
}

/**
 * The version a roll saved now records (V5 a): the one on screen, a link's
 * included, by its id, date and time. The Latest's id too, not "the
 * Latest": once a release makes it an older version, its row says so. None
 * for a Classic roll, which runs on no army data.
 * @param {VisitState & Pick<import('../types.js').AppState, 'mode'>} state
 * @param {Versions} versions
 * @returns {RollArmy | undefined}
 */
export function rollArmy(state, versions) {
  if (state.mode !== MODES.matchup) return undefined;
  const {id, date, time} = armyVersion(state, versions).version;
  return {id, date, time};
}

/**
 * A version by its date alone, where no Corvus Belli version is shown (a
 * saved roll's row, a link's card): "17 Dec 2026". With the time (UTC) when
 * another version the build lists has the same date: versionName's twins,
 * by date alone. The test copy, whose date is the live data's, by its
 * name, and never as a twin (Alex, 2026-12-27). From the version's id,
 * date and time, so one this build no longer lists is named too.
 * @param {RollArmy} army the version's (a SavedRoll's army, or an ArmyVersion)
 * @param {readonly ArmyVersion[]} versions the build's
 * @param {Translator} [t]
 */
export function versionDateName(army, versions, t = tEn) {
  if (versions.some((v) => v.id === army.id && v.testCopy)) return t('army.testCopy');
  const date = dayText(army.date, t);
  const twin = versions.some((v) => v.id !== army.id && !v.testCopy && v.date === army.date);
  return twin ? t('army.dateAt', {date, time: army.time}) : date;
}

/**
 * What a saved roll's row says of its army data (V5 a, Alex, 2026-12-25):
 * the version it was saved on, by its date (versionDateName), when that
 * isn't `shown`, the version on screen (armyVersion), which loading the
 * roll keeps, so its numbers can differ from those it was saved with. From
 * what the roll recorded, so a version this build no longer lists is named
 * too. Null for a roll on `shown`, a Classic roll and one saved before
 * rolls recorded their version.
 * @param {RollArmy | undefined} army the roll's (SavedRoll army)
 * @param {ArmyVersion} shown
 * @param {Versions} versions
 * @param {Translator} [t]
 * @returns {string | null}
 */
export function rollArmyNote(army, shown, versions, t = tEn) {
  if (!army || army.id === shown.id) return null;
  return t('saved.army', {name: versionDateName(army, versions, t)});
}
