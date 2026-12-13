// Results when the roll is not face to face: a Direct Template against an
// attack (the template doesn't roll), or two rolls that don't oppose each
// other (rules/opposed.js: Smoke and what it doesn't oppose, two evasions).
// Each attack is its own event and both can wound in the same order. One combined bar would
// mislead, so each attack gets its own (card: two stacked bars; sheet: the
// four ways the order can end, then each attack in detail).
import Headline from './Headline.jsx';
import {pct, shade, shadeInk, shows} from '../results/summary.js';
import {unopposedTiles} from '../results/unopposed.js';
import {Rich, useT} from './i18n.jsx';

/** @typedef {import('../types.js').AttackOnItsOwn} AttackOnItsOwn */
/** @typedef {'active' | 'reactive'} Role */
/** @typedef {'dodge' | 'reset'} Evasion */
/** @typedef {import('../results/unopposed.js').UnopposedSummary} UnopposedSummary */

/** @param {AttackOnItsOwn} a */
const top = (a) => [3, 2, 1].find((w) => shows(a.wounds[w - 1])) ?? 0;

// One attack's bar: wounds (most first for the active side, mirrored for the
// reactive), then saved, then missed. Nothing for outcomes that can't happen.
// 1, 2 and 3+ wounds take the face-to-face shades for three states (steps 3,
// 5, 6), so the deepest is the most wounds here too.
/** @param {{a: AttackOnItsOwn, side: Role, thin?: boolean, labels?: boolean, evade?: Evasion | null}} props */
function AttackBar({a, side, thin = false, labels = false, evade = null}) {
  const t = useT();
  /** @type {{key: string, chance: number, bg?: string, ink?: string, cls?: string, text: string}[]} */
  // A State (Smoke placed, Isolated) takes the first segment: its name, not a count.
  const wounds = [3, 2, 1].map((w) => ({key: `w${w}`, chance: a.wounds[w - 1], bg: shade(side, w - 1, 3), ink: shadeInk(side, w - 1, 3),
    text: a.state ? /** @type {string} */ (a.state) : w === top(a) ? `${w}+` : `${w}`}));
  /** @type {typeof wounds} */
  const rest = [
    {key: 'saved', chance: a.saved, cls: 'seg-none', text: t('unopposed.saved')},
    {key: 'miss', chance: a.miss, cls: 'seg-miss', text: t(evade ? 'unopposed.fail' : 'unopposed.miss')},
  ];
  const segs = (side === 'active' ? [...wounds, ...rest] : [...[...rest].reverse(), ...[...wounds].reverse()]).filter((x) => shows(x.chance));
  return (
    <div className={`bar attack-bar${thin ? ' thin' : ''}`}>
      {segs.map((x) => (
        <span key={x.key} className={x.cls ? `${x.cls} seg-l` : 'seg-l'} style={{width: `${100 * x.chance}%`, background: x.bg, color: x.ink}}>
          {labels && x.chance > 0.07 ? x.text : ''}
        </span>
      ))}
    </div>
  );
}

// Card body: the two headline numbers, one thin bar per attack.
/** @param {{s: UnopposedSummary, h: import('../types.js').Headline, choice: import('../types.js').HeadlineChoice}} props */
export function UnopposedCardBody({s, h, choice}) {
  return (
    <>
      <Headline h={h} choice={choice} />
      <AttackBar a={s.attacks.active} side="active" thin />
      <AttackBar a={s.attacks.reactive} side="reactive" thin />
      <div className="split"><span>{h.small[0]}</span><span>{h.small[1]}</span></div>
    </>
  );
}

// A Dodge or Reset (against Smoke, or another evasion) is not an attack: it
// succeeds or fails.
/** @param {{a: AttackOnItsOwn, side: Role, name: string, dice?: string, evade: Evasion | null}} props */
function AttackDetail({a, side, name, dice, evade}) {
  const t = useT();
  const most = top(a);
  const fails = t(evade ? 'unopposed.fails' : 'unopposed.misses');
  // Rendered by then (state/matchupView.js renderMatchup).
  const state = /** @type {string | null} */ (a.state);
  const rows = /** @type {[string, number][]} */ (state ? [[state, a.wounded], [fails, a.miss]] : [
    ...[3, 2, 1].filter((w) => w <= most).map((w) => /** @type {[string, number]} */ ([w === most ? t('unopposed.atLeast', {count: w}) : t('state.wounds', {count: w}), a.wounds[w - 1]])),
    [t('unopposed.hitsAllSaved'), a.saved],
    [fails, a.miss],
  ]).filter(([, p]) => shows(p));
  return (
    <div className="attack">
      <div className={`ledger-top c-${side}`}><span>{t(evade ? `unopposed.${evade}` : 'unopposed.attack', {name})}</span><span>{dice}</span></div>
      <AttackBar a={a} side={side} labels evade={evade} />
      <div className="pct-list">
        {rows.map(([k, p]) => <div key={k}><span>{k}</span><span>{pct(p)}</span></div>)}
        {!state && <div className="muted"><span>{t('headline.wpoLabel')}</span><span>{a.wpo.toFixed(2)}</span></div>}
      </div>
    </div>
  );
}

// Sheet body: why it's two attacks, how the order can end, each attack in detail.
// evasion: which side's roll is a Dodge or Reset (headline.js h.evasion).
/** @param {{s: UnopposedSummary, ledger?: import('../types.js').MatchupView['ledger'], diceLine?: {active?: string, reactive?: string} | null, evasion?: Record<Role, Evasion | null>}} props */
export function UnopposedSheetBody({s, ledger, diceLine, evasion}) {
  const t = useT();
  const names = ledger?.names ?? {A: t('side.active'), B: t('side.reactive')};
  const tiles = unopposedTiles(s, names, t);
  return (
    <>
      <p className="explain"><Rich text={t('unopposed.explain')} tags={{b: (text) => <b>{text}</b>}} /></p>
      <span className="label">{t('unopposed.thisOrder')}</span>
      <div className="tiles4">
        {tiles.map((x) => (
          <div key={x.k} className="tile4">
            <span className={`n ${x.cls}`}>{pct(x.p)}</span>
            <span className="t">{x.text}</span>
          </div>
        ))}
      </div>
      <AttackDetail a={s.attacks.active} side="active" name={names.A} dice={diceLine?.active} evade={evasion?.active ?? null} />
      <AttackDetail a={s.attacks.reactive} side="reactive" name={names.B} dice={diceLine?.reactive} evade={evasion?.reactive ?? null} />
    </>
  );
}
