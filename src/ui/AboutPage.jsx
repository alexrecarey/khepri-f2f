// The About page behind the ⋯ menu (phone; the desktop dialog in DeskMenu.jsx
// reuses the parts), and the build's version and the army data it shows.
import {useMemo} from 'react';
import {DROPPED, VERSIONS} from '../data/army.js';
import {armyAbout} from '../state/armyVersion.js';
import {useAppState} from '../state/store.js';
import {Page} from './Sheet.jsx';
import {Rich, useT} from './i18n.jsx';
import {back} from './nav.js';

export const VERSION = typeof __APP_VERSION__ === 'undefined' ? 'dev' : __APP_VERSION__;

// The army data version the app loads, a link's included, by name, and
// the Latest's when it isn't that one (state/armyVersion.js armyAbout):
// About and the menu.
export function useArmyAbout() {
  const t = useT();
  const prefs = useAppState((s) => s.prefs);
  const linkArmy = useAppState((s) => s.linkArmy);
  return useMemo(() => armyAbout({prefs, linkArmy}, VERSIONS, t), [prefs, linkArmy, t]);
}

// After the army data's name: that it isn't the Latest, and how many older
// versions the build left out (data/army.js DROPPED), each on its own line.
/** @param {{about: ReturnType<typeof useArmyAbout>}} props */
export function ArmyDataNotes({about}) {
  const t = useT();
  return (
    <>
      {about.latest && <><br />{t('about.notLatest', {latest: about.latest})}</>}
      {DROPPED > 0 && <><br />{t('about.dropped', {count: DROPPED})}</>}
    </>
  );
}

// About text shared by the phone page and the desktop dialog.
/** @param {string} href */
const link = (href) => /** @param {string} text */ (text) => <a href={href}>{text}</a>;
export function AboutIntro() {
  const t = useT();
  return (
    <>
      <p>{t('about.intro')}</p>
      <p>{t('about.madeBy')}</p>
    </>
  );
}
export function AboutLinks() {
  const t = useT();
  return (
    <>
      <p>
        <Rich text={t('about.source')} tags={{a: link('https://github.com/alexrecarey/khepri-f2f')}} />
        {' · '}
        <Rich text={t('about.poweredBy')} tags={{a: link('https://github.com/HighDiceRoller/icepool'), b: link('https://github.com/HighDiceRoller')}} />
      </p>
      {/* The classic calculator is the pre-Matchup app, frozen on branch n5classic. */}
      <p>
        <Rich text={t('about.classic')} tags={{a: link('https://n5classic.infinitythecalculator.com')}} />
        {' · '}<a href="https://n4.infinitythecalculator.com">{t('about.n4')}</a>
      </p>
    </>
  );
}
const CONTACT_EMAIL = 'khepri@infinitythecalculator.com';
export function AboutContact() {
  const t = useT();
  return <p><Rich text={t('about.contact', {email: CONTACT_EMAIL})} tags={{a: link(`mailto:${CONTACT_EMAIL}`)}} /></p>;
}

// One overlay, so Back closes it.
export function AboutPage() {
  const t = useT();
  const army = useArmyAbout();
  return (
    <Page title={t('about.title')} className="from-menu" onBack={back}>
      <div className="about">
        <span className="about-title">Infinity the Calculator</span>
        <AboutIntro />
        <AboutContact />
        <AboutLinks />
        <p>{t('about.trademark')}</p>
        <p className="small-print">
          {t('about.armyDataSnapshot', {date: ` · ${army.name}`})}<ArmyDataNotes about={army} /><br />
          {t('about.rules')}: N5<br />
          {t('about.app')}: v{VERSION}
        </p>
      </div>
    </Page>
  );
}
