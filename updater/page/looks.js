// How each part the status page shows stands (glance.js), as its tag and
// readout say it: a tone (colour and shape) and a word.

/** @type {Record<import('./glance.js').LiveRead['kind'], import('./html.js').Look>} */
export const LIVE_LOOK = {live: {tone: 'ok', word: 'Live'}, none: {tone: 'none', word: 'None'}, broken: {tone: 'bad', word: 'Unreadable'}};
/** @type {Record<import('./glance.js').AutoLive['is'], import('./html.js').Look>} */
export const AUTO_LIVE_LOOK = {on: {tone: 'ok', word: 'On'}, paused: {tone: 'paused', word: 'Paused'}, never: {tone: 'off', word: 'Off'},
  unreadable: {tone: 'bad', word: 'Off'}};
/** @type {Record<import('./glance.js').CheckIs, import('./html.js').Look>} */
export const CHECK_LOOK = {none: {tone: 'none', word: 'None'}, unreadable: {tone: 'bad', word: 'Unreadable'}, running: {tone: 'run', word: 'Running'},
  stopped: {tone: 'warn', word: 'Stopped'}, failed: {tone: 'bad', word: 'Failed'}, unchanged: {tone: 'ok', word: 'Nothing new'},
  changed: {tone: 'ok', word: 'New files'}};
/** @type {Record<import('./glance.js').BuildIs, import('./html.js').Look>} */
export const BUILD_LOOK = {none: {tone: 'none', word: 'None'}, unreadable: {tone: 'bad', word: 'Unreadable'}, started: {tone: 'run', word: 'Started'},
  queued: {tone: 'run', word: 'Queued'}, 'not-started': {tone: 'warn', word: 'Not started'}, succeeded: {tone: 'ok', word: 'Built'},
  failed: {tone: 'bad', word: 'Failed'}, canceled: {tone: 'bad', word: 'Canceled'}};
/** What a snapshot's checks said (glance.js ChecksSaid), as its row says it. @type {Record<import('./glance.js').ChecksSaid['found'], import('./html.js').Look>} */
export const SAID_LOOK = {unknown: {tone: 'none', word: 'unknown'}, unfinished: {tone: 'warn', word: 'checks did not finish'},
  pass: {tone: 'ok', word: 'checks pass'}, fail: {tone: 'bad', word: 'checks FAIL'}};
