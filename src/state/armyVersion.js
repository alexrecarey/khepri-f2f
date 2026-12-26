// Which version of the army data the Matchup side runs on (the
// army-versions plan, Alex's answers of 2026-12-25): the one chosen in
// Settings (prefs.army), else the Latest, the first the build lists. The
// build's list (data/army.js VERSIONS) is passed in, as state/ never imports
// data/. An id the list lacks (a version a later build no longer ships, past
// V1 a's cap) reads as the Latest, and the Matchup screen says so (V7 a).
// A share link opens on the player's own choice: links don't carry a
// version yet.
//
// A version is named by its date and Corvus Belli's version (V2 a), as the
// build gives them (types.js ArmyVersion), and the test copy by its flag.
// "Not the Latest" shows in Settings, About and as a line on the Matchup
// screen, with a button back to the Latest (V7 a).
import {tEn} from '../i18n/index.js';

/** @typedef {import('../types.js').ArmyVersion} ArmyVersion */
/** @typedef {readonly [ArmyVersion, ...ArmyVersion[]]} Versions the build's, newest first */
/** @typedef {Pick<import('../types.js').AppState, 'prefs'>} ChoiceState */
/** @typedef {import('../types.js').Translator} Translator */

// The Settings value of the Latest (a select's value is a string): the
// pref is then null.
export const LATEST = '';

// The id chosen in Settings, or null for the Latest.
/** @param {ChoiceState} state */
export const chosenId = (state) => state.prefs.army ?? null;

/**
 * The version that loads, and `gone` when the one chosen isn't listed.
 * @param {ChoiceState} state
 * @param {Versions} versions
 * @returns {{version: ArmyVersion, gone: boolean}}
 */
export function armyVersion(state, versions) {
  const id = chosenId(state);
  const chosen = id === null ? undefined : versions.find((v) => v.id === id);
  return {version: chosen ?? versions[0], gone: id !== null && !chosen};
}

/**
 * The action that chooses a version: a Settings value (LATEST, or an id).
 * @param {string} value
 * @returns {import('../types.js').Action}
 */
export const chooseArmy = (value) => ({type: 'setPref', key: 'army', value: value === LATEST ? null : value});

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

/**
 * What Settings shows (V1 a): null with one version, so the setting is
 * hidden and nothing changes. Else each choice, the Latest first (named by
 * the newest; it follows each release), then each older version newest
 * first, then a preview's test copy; `value`, the one chosen (LATEST when
 * none is); and `gone` when the one chosen is no longer listed. A version
 * chosen by id that is now the newest (a release rolled back onto it) is
 * listed under its own name too and stays chosen: it isn't the Latest, as
 * it won't follow the next release, and choosing the Latest unpins it.
 * @param {ChoiceState} state
 * @param {Versions} versions
 * @param {Translator} [t]
 * @returns {{choices: {value: string, name: string}[], value: string, gone: boolean} | null}
 */
export function armySetting(state, versions, t = tEn) {
  if (versions.length < 2) return null;
  const {version, gone} = armyVersion(state, versions);
  const chosen = gone ? null : chosenId(state);
  return {
    choices: [
      {value: LATEST, name: t('army.latest', {name: versionName(versions[0], versions, t)})},
      ...versions.filter((v) => v !== versions[0] || v.id === chosen).map((v) => ({value: v.id, name: versionName(v, versions, t)})),
    ],
    value: chosen === null ? LATEST : version.id,
    gone,
  };
}

/**
 * What the Matchup screen says of the army data (V7 a). `text`: its line,
 * which offers the Latest (chooseArmy(LATEST)), null when the Latest loads
 * as chosen; while an older version loads (`loading`: it is fetched, which
 * can take seconds, and the sides are empty meanwhile), that it is
 * loading. `what`: what a failed load couldn't load (ui/LoadFailed.jsx);
 * `older`: the version that loads isn't the Latest, so a failed load
 * offers the Latest too.
 * @param {ChoiceState} state
 * @param {Versions} versions
 * @param {Translator} [t]
 * @param {boolean} [loading] the version's army data is loading
 */
export function armyNotice(state, versions, t = tEn, loading = false) {
  const {version, gone} = armyVersion(state, versions);
  const older = version !== versions[0];
  const name = versionName(version, versions, t);
  return {
    text: older ? t(loading ? 'army.loading' : 'army.chosen', {name}) : gone ? t('army.gone') : null,
    what: older ? t('load.armyVersion', {name}) : t('load.armyData'),
    older,
  };
}

/**
 * What About and the menu say of the army data: the version that loads,
 * by name, and the Latest's when it isn't that one. With one version, its
 * date alone, as before a version could be chosen.
 * @param {ChoiceState} state
 * @param {Versions} versions
 * @param {Translator} [t]
 * @returns {{name: string, latest: string | null}}
 */
export function armyAbout(state, versions, t = tEn) {
  const {version} = armyVersion(state, versions);
  if (versions.length < 2) return {name: version.date, latest: null};
  return {name: versionName(version, versions, t), latest: version === versions[0] ? null : versionName(versions[0], versions, t)};
}
