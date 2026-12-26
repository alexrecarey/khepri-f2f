// The menu on wide screens (design canvas Final: "Desktop menu — header
// buttons (A)"): Saved, Settings and About sit in the header and each opens a
// centred dialog (DeskDialog.jsx); the open one's button stays pressed. The
// phone keeps the ⋯ menu sheet and full-screen pages (Menu.jsx,
// SettingsPage.jsx, AboutPage.jsx).
import {useMemo} from 'react';
import {dispatch, useAppState} from '../state/store.js';
import {AboutContact, AboutIntro, AboutLinks, ArmyDataNotes, VERSION, useArmyAbout} from './AboutPage.jsx';
import {ArmyVersionSetting, LanguageSetting, StartFaction, UnifiedSaveSetting, clearRecents, clearSaved, useArmySetting} from './SettingsPage.jsx';
import DeskDialog from './DeskDialog.jsx';
import {HEADLINES, headline} from '../results/headline.js';
import {headlineChoice, setHeadline} from '../state/headlines.js';
import {useT} from './i18n.jsx';
import {BookmarkIcon, GearIcon, InfoIcon} from './icons.jsx';
import {summarize} from '../results/summary.js';

// A second click on the open page's button closes it.
/** @typedef {NonNullable<import('../types.js').UiState['overlay']>} Overlay */

/**
 * @param {Overlay} overlay
 * @param {boolean} open
 */
const toggle = (overlay, open) => dispatch(open ? {type: 'back'} : {type: 'openOverlay', overlay});

export function HeaderButtons() {
  const t = useT();
  const overlay = useAppState((s) => s.ui.overlay);
  const savedCount = useAppState((s) => s.lists.saved.length);
  // name: the overlay; label: the button's text, or null for an icon named `aria`.
  /**
   * @param {Overlay} name
   * @param {string | null} label
   * @param {import('react').ReactNode} icon
   * @param {import('react').ReactNode} [extra]
   * @param {string} [aria]
   */
  const button = (name, label, icon, extra, aria) => (
    <button type="button" className={`hdr-btn${label ? '' : ' icon'}`} aria-pressed={overlay === name}
      aria-label={label ? undefined : aria} onClick={() => toggle(name, overlay === name)}>
      {icon}{label}{extra}
    </button>
  );
  return (
    <span className="hdr-btns">
      {button('saved', t('menu.saved'), <BookmarkIcon />, savedCount > 0 && <span className="n">{savedCount}</span>)}
      {button('settings', t('settings.title'), <GearIcon />)}
      {button('about', null, <InfoIcon />, null, t('about.title'))}
    </span>
  );
}

// results: {result, targets, params} of the roll on screen, so each choice
// shows what the card would read with it (the active side's number).
/** @param {{factions: {id: number, name: string}[], results: {result: import('../types.js').EngineResult | null, targets: import('../types.js').MatchupCore['targets'], params: import('../types.js').Params | null}}} props */
export function SettingsDialog({factions, results}) {
  const t = useT();
  const choice = useAppState((s) => headlineChoice(s.prefs));
  const army = useArmySetting();
  const s = useMemo(() => summarize(results.result, results.targets, results.params), [results.result, results.targets, results.params]);
  return (
    <DeskDialog title={t('settings.title')} size="settings">
      <div className="ds-body">
        <div className="ds-group">
          <span className="label" id="ds-headline">{t('settings.resultsCard')}</span>
          <div className="ds-choices" role="radiogroup" aria-labelledby="ds-headline">
            {HEADLINES.map((c) => (
              <label key={c} className="ds-choice">
                <input type="radio" name="headline" value={c} checked={choice === c} onChange={() => dispatch(setHeadline(c))} />
                <span className="radio-text"><span>{t(`headline.${c}`)}</span><span className="note">{t(`headline.${c}Hint`)}</span></span>
                {s && <span className="val">{headline(s, c, results.params, null, t).text.active}</span>}
              </label>
            ))}
          </div>
          <span className="note">{t('settings.headlineNoteDesk')}</span>
        </div>
        <div className="ds-col">
          <div className="ds-group">
            <span className="label">{t('settings.startingFactions')}</span>
            <StartFaction side="A" label={t('settings.activeSide')} factions={factions} className="c-active" />
            <StartFaction side="B" label={t('settings.reactiveSide')} factions={factions} className="c-reactive" />
          </div>
          {army && (
            <div className="ds-group">
              <span className="label">{t('settings.armyData')}</span>
              <ArmyVersionSetting setting={army} />
            </div>
          )}
          <div className="ds-group">
            <span className="label">{t('settings.classic')}</span>
            <div className="ds-choices"><UnifiedSaveSetting className="ds-choice" /></div>
          </div>
          <div className="ds-group">
            <span className="label">{t('settings.language')}</span>
            <LanguageSetting />
          </div>
          <div className="ds-group">
            <span className="label">{t('settings.yourData')}</span>
            <div className="ds-actions">
              <button type="button" className="btn" onClick={clearRecents(t)}>{t('settings.clearRecents')}</button>
              <button type="button" className="btn danger" onClick={clearSaved(t)}>{t('settings.deleteSaved')}</button>
            </div>
            <span className="note">{t('settings.savedOnDevice')}</span>
          </div>
        </div>
      </div>
    </DeskDialog>
  );
}

export function AboutDialog() {
  const t = useT();
  const army = useArmyAbout();
  return (
    <DeskDialog title={t('about.title')} size="about">
      <div className="da-body">
        <span className="da-title">Infinity the Calculator</span>
        <AboutIntro />
        <AboutContact />
        <AboutLinks />
        <p>{t('about.trademark')}</p>
        <dl className="da-facts">
          <dt>{t('about.armyData')}</dt><dd>Corvus Belli Infinity Army · {army.name}<ArmyDataNotes about={army} /></dd>
          <dt>{t('about.rules')}</dt><dd>N5</dd>
          <dt>{t('about.app')}</dt><dd>v{VERSION}</dd>
        </dl>
      </div>
    </DeskDialog>
  );
}
