// The trooper picker's drill-in screens (TrooperPicker.jsx): a unit type's
// units, a unit's loadouts. Each is a plain function
// returning the <Page>, not a component: the picker's root element must stay
// a <Page> from one screen to the next so React updates it in place and its
// focus and viewport hooks don't start over on every drill-in or Back.
// Each takes the picker's `t`, `searcher`, `scope`, `color`, `army`, the
// stack's top entry, `factionName(id)`, `pop` (Back) and the callbacks it
// dispatches with.
import {crestForRow} from '../../army/crests.js';
import {CardCrest} from '../Crest.jsx';
import {Page} from '../Sheet.jsx';
import {typeName} from './constants.js';
import {groupLoadouts, orderLoadouts, profileGroups, statLine} from '../../state/pickerView.js';
import ProfileGroup from './ProfileGroup.jsx';
import {LoadoutRow, UnitResult} from './Rows.jsx';

/** @typedef {import('../../types.js').Translator} Translator */
/** @typedef {import('../../types.js').Searcher} Searcher */
/** @typedef {import('../../types.js').Army} Army */
/** @typedef {import('../../types.js').ProfileHit} ProfileHit */
/** @typedef {import('../../types.js').UnitHit} UnitHit */
/** @typedef {(id: number | null | undefined) => string} FactionName */

// top: {view: 'type', type}. openUnit(u) drills into the unit.
/**
 * @param {{t: Translator, searcher: Searcher, army: Army | null, scope: number | null, top: {view: 'type', type: string}, factionName: FactionName, pop: () => void, openUnit: (u: UnitHit) => void}} props
 */
export function typeScreen({t, searcher, army, scope, top, factionName, pop, openUnit}) {
  const units = searcher.unitsOfType(top.type, scope);
  return (
    <Page title={typeName(t, top.type)} subtitle={`${factionName(scope)} · ${t('picker.units', {count: units.length})}`} onBack={pop}>
      {units.map((u) => <UnitResult key={u.key} u={u} onOpen={openUnit} army={army} factionName={factionName} />)}
    </Page>
  );
}

// top: {view: 'unit', key, unitId, name}. pick(hit) is the player's choice.
/**
 * @param {{t: Translator, searcher: Searcher, army: Army | null, scope: number | null, color: string, top: {view: 'unit', key: string, unitId: number, name: string},
 *   factionName: FactionName, pop: () => void, pick: (hit: ProfileHit) => void}} props
 */
export function unitScreen({t, searcher, army, scope, color, top, factionName, pop, pick}) {
  // A Team-Ops trooper's key: its own loadouts and stats.
  const rows = searcher.unitRows(top.key, scope);
  const pgroups = army ? profileGroups(army, rows) : null;
  // The unit's crest behind the header, cut by its corner, like the side
  // cards (canvas, "Header crest B"): its first profile's, not the
  // cheapest loadout's (a Spec-Ops' SpecBot).
  const crest = <CardCrest slug={army ? crestForRow(army, pgroups?.[0].items[0].hit ?? rows[0]) : null} />;
  if (pgroups) {
    return (
      <Page title={top.name} subtitle={`${factionName(scope)} · ${t('picker.profiles', {count: pgroups.length})} · ${t('picker.loadoutCount', {count: rows.length})}`}
        onBack={pop} action={crest} className="unit-page">
        {pgroups.map((g) => <ProfileGroup key={g.key} g={g} onPick={pick} color={color} army={army} />)}
      </Page>
    );
  }
  // No sections: the rows are one profile group's.
  const stats = statLine(army, top.unitId, rows[0]?.armyFactionId, rows[0]?.groupId);
  /** @type {{key: string, name?: null, items: ProfileHit[]}[]} */
  const groups = army ? groupLoadouts(army, orderLoadouts(army, rows)) : [{key: 'all', name: null, items: rows}];
  return (
    <Page title={top.name} subtitle={`${factionName(scope)} · ${t('picker.profiles', {count: rows.length})}`} onBack={pop}
      action={crest} className="unit-page">
      {stats && (
        <div className="stat-line">{stats.map(([k, v]) => <span key={k}><b>{t(`stat.${k.toLowerCase()}`)}</b> {v}</span>)}</div>
      )}
      {groups.map((g) => (
        <div key={g.key}>
          {g.key !== 'all' && <div className="list-head">{t(`reach.${g.key}`)}</div>}
          {g.items.map((h) => <LoadoutRow army={army} color={color} key={h.rowId} hit={h} onPick={pick} />)}
        </div>
      ))}
    </Page>
  );
}
