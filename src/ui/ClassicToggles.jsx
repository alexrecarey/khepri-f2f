// Classic's controls for the whole roll: Face to face or Not opposed, two
// chips that work as tabs in a row of their own above both sides (the choice
// changes the roll for both; Alex, 2026-12-03), and the fixed die (AC2), a
// toggle in the reactive side's row (state/classicView.js fixedDieHelps says
// when).
import {useT} from './i18n.jsx';

/** @typedef {import('../types.js').Params} Params */
/** @typedef {(key: keyof Params) => (value: boolean) => void} SetParam */

// pressed: the class it takes when on (the side's colour).
/** @param {{k: 'fixedFaceToFace', name: string, params: Params, setParam: SetParam, pressed: string}} props */
export function RollToggle({k, name, params, setParam, pressed}) {
  return (
    <button type="button" className={`chip solid${params[k] ? ` ${pressed}` : ''}`} aria-pressed={params[k]}
      onClick={() => setParam(k)(!params[k])}>
      {params[k] ? `${name} ✓` : name}
    </button>
  );
}

// The stored choice is still the one unopposed flag: Face to face is it off,
// Not opposed on. Built like the top bar's Matchup | Classic switch (a group
// of buttons, the selected one pressed); the selected chip is the neutral
// pressed one, and picking it again does nothing.
/** @param {{params: Params, setParam: SetParam}} props */
export function RollRow({params, setParam}) {
  const t = useT();
  /** @type {[boolean, string, string | undefined][]} */
  const tabs = [[false, t('results.faceToFace'), undefined], [true, t('classic.notOpposed'), t('classic.notOpposedHint')]];
  return (
    <div className="classic-roll row-wrap" role="group" aria-label={t('classic.rollKind')}>
      {tabs.map(([unopposed, name, title]) => (
        <button type="button" key={name} className={`chip solid${params.unopposed === unopposed ? ' on-plain' : ''}`}
          aria-pressed={params.unopposed === unopposed} title={title}
          onClick={() => { if (params.unopposed !== unopposed) setParam('unopposed')(unopposed); }}>
          {name}
        </button>
      ))}
    </div>
  );
}
