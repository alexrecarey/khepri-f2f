// A side card's weapon buttons (CC weapons included): each weapon a button,
// a weapon with several fire modes a group (name + one button per mode).
import {weaponName} from '../army/names.js';
import {isPseudo} from '../army/weapons.js';
import {pickWeapon} from '../state/actions.js';
import {dispatch} from '../state/store.js';
import {useT} from './i18n.jsx';

// Button text: the short name and fire mode, "Missile L. (Blast)"; the title
// the full name (army/names.js weaponName). The full stat line (B, PS, ammo)
// belongs to the results, not to a button.
/** @typedef {import('../types.js').WeaponEntry} WeaponEntry */

/**
 * @param {import('../types.js').Side} side
 * @param {import('../types.js').Choice} w
 * @param {boolean} sfOn the side is in Suppressive Fire State (state/actions.js pickWeapon)
 */
const pick = (side, w, sfOn) => dispatch(pickWeapon(side, w, sfOn));

// On the picked weapon in Suppressive Fire State: it fires in SF Mode.
function SfTag() {
  const t = useT();
  return <span className="sf-tag" title={t('ledger.suppressiveFireMode')}>{t('weapon.sfTag')}</span>;
}

/**
 * @param {import('../types.js').Side} side
 * @param {import('../types.js').DodgeToggle} x
 */
const toggle = (side, x) => dispatch({type: 'patchSide', side, patch: {[x.key]: !x.on}});

// The picked Dodge, expanded: [Dodge | Bangbomb | IMM-A]. The
// name is filled; a toggle that is on is filled at half strength, so it
// reads as part of the Dodge, not a second pick.
/** @param {{side: import('../types.js').Side, w: import('../types.js').Choice, toggles: import('../types.js').DodgeToggle[], color: string}} props */
function DodgeGroup({side, w, toggles, color}) {
  const t = useT();
  const name = weaponName(w, t);
  return (
    <span className={`btn-group on ${color}`} role="group" aria-label={name}>
      <button type="button" className="g-name" aria-pressed onClick={() => pick(side, w, false)}>{name}</button>
      {toggles.map((x) => (
        <button type="button" key={x.key} className={`g-mode g-toggle${x.on ? ' on' : ''}`} aria-pressed={x.on} onClick={() => toggle(side, x)}>
          {t(`chip.${x.key}`)}
        </button>
      ))}
    </span>
  );
}

// sfOn: the picked weapon fires in SF Mode (state/matchupView.js suppressiveFireOn).
/** @param {{side: import('../types.js').Side, groups: import('../types.js').WeaponGroup[], selected: string | null, color: string, dodgeToggles?: import('../types.js').DodgeToggle[], sfOn?: boolean}} props */
export default function WeaponButtons({side, groups, selected, color, dodgeToggles = [], sfOn = false}) {
  const t = useT();
  return (
    <div className="row-wrap" role="group" aria-label={t('side.weapon')}>
      {groups.map((g) => (g.modes ? (
        // One weapon, several fire modes, best first for this side: the
        // name picks the first; name and chosen mode are filled, the
        // other modes outlined.
        <span key={g.key} className={`btn-group ${color}${g.modes.some((w) => w.key === selected) ? ' on' : ''}`}
          role="group" aria-label={weaponName(g.modes[0], t, {short: true})}>
          {/* A group with modes has their labels, rendered (renderMatchup). */}
          <button type="button" className="g-name" title={`${weaponName(g.modes[0], t)}: ${/** @type {Map<string, string>} */ (g.labels).get(g.modes[0].key)}`}
            aria-pressed={g.modes.some((w) => w.key === selected)} disabled={g.off} onClick={() => pick(side, /** @type {WeaponEntry[]} */ (g.modes)[0], sfOn)}>
            {weaponName(g.modes[0], t, {short: true})}
          </button>
          {/** @type {WeaponEntry[]} */ (g.modes).map((w) => (
            <button type="button" key={w.key} className={`g-mode${selected === w.key ? ' on' : ''}`}
              aria-pressed={selected === w.key} title={weaponName(w, t, {mode: true})} disabled={g.off} onClick={() => pick(side, w, sfOn)}>
              {/** @type {Map<string, string>} */ (g.labels).get(w.key)}
              {sfOn && selected === w.key && <SfTag />}
            </button>
          ))}
        </span>
      ) : selected === g.w.key && dodgeToggles.length > 0 ? (
        // The toggles are the picked Dodge's (state/matchupView.js): there are
        // some only while a Dodge is picked.
        <DodgeGroup key={g.key} side={side} w={g.w} toggles={dodgeToggles} color={color} />
      ) : (
        <button type="button" key={g.key} className={`btn${selected === g.w.key ? ` on ${color}` : ''}`}
          aria-pressed={selected === g.w.key} title={isPseudo(g.w) ? undefined : weaponName(g.w, t, {mode: true})}
          disabled={g.off} onClick={() => pick(side, g.w, sfOn)}>
          {weaponName(g.w, t, {short: true, mode: true})}
          {sfOn && selected === g.w.key && <SfTag />}
        </button>
      )))}
    </div>
  );
}
