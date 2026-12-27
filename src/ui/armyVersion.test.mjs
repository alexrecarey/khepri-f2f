// The army data version's wiring in the components, read as text: the
// Settings row's way back, and App's load of the Latest's files. What they
// show and when is state/armyVersion.test.mjs.
// Run with: yarn test:js
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

// No test renders a component (there is no DOM here): the Settings row is
// read as text, so that leaving the button or the focus move out fails.
test('Settings\' version row renders that way back, its label and its action, outside the select\'s description; then the focus moves to the select', () => {
  const source = readFileSync(new URL('./SettingsPage.jsx', import.meta.url), 'utf8');
  const row = source.slice(source.indexOf('export function ArmyVersionSetting'), source.indexOf('\n}\n', source.indexOf('export function ArmyVersionSetting')));
  assert.match(row, /const wayBack = setting\.back;/);
  assert.match(row, /<button type="button" className="link-btn" onClick=\{\(\) => \{ dispatch\(wayBack\.action\); select\.current\?\.focus\(\); \}\}>/,
    'the button dispatches the way back, then focuses the select, as the button goes');
  assert.match(row, /<select ref=\{select\} [^>]*aria-describedby=\{noteId\}/, 'the select it focuses, described by the note');
  assert.match(row, />\{wayBack\.label\}<\/button>/, 'the button says where it goes');
  assert.match(row, /<span id=\{noteId\}>\{setting\.note\}<\/span>/, 'the description is the note alone: a screen reader doesn\'t read the button with it');
});

// No test renders App (there is no DOM here): it is read as text, so that
// leaving the call out fails.
test('the app loads the Latest\'s files once the version on screen has loaded, in the app\'s language', () => {
  const source = readFileSync(new URL('../App.jsx', import.meta.url), 'utf8');
  assert.match(source, /const \{army, [^}]*\} = useArmy\(matchupMode, useArmyVersion\(\), lang\);\n\s*useWarmLatest\(army !== null, lang\);/);
});
