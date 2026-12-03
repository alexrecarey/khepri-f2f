// Classic's switches for the whole roll: Not opposed, in a row of its own
// above both sides (it changes the roll for both), and the fixed die (AC2),
// in the reactive side's row (state/classicView.js fixedDieHelps says when).
import {useT} from './i18n.jsx';

/** @typedef {import('../types.js').Params} Params */
/** @typedef {(key: keyof Params) => (value: boolean) => void} SetParam */

// pressed: the class it takes when on (a side's colour, or the neutral on-plain).
/** @param {{k: 'fixedFaceToFace' | 'unopposed', name: string, title?: string, params: Params, setParam: SetParam, pressed: string}} props */
export function RollToggle({k, name, title, params, setParam, pressed}) {
  return (
    <button type="button" className={`chip solid${params[k] ? ` ${pressed}` : ''}`} aria-pressed={params[k]} title={title}
      onClick={() => setParam(k)(!params[k])}>
      {params[k] ? `${name} ✓` : name}
    </button>
  );
}

// Not opposed: each side makes its own Normal Roll, no Face to Face Roll.
/** @param {{params: Params, setParam: SetParam}} props */
export function RollRow({params, setParam}) {
  const t = useT();
  return (
    <div className="classic-roll row-wrap">
      <RollToggle k="unopposed" name={t('classic.notOpposed')} title={t('classic.notOpposedHint')} params={params} setParam={setParam} pressed="on-plain" />
    </div>
  );
}
