// The updater's pages' markup (status.js): one self-contained response,
// its styles and fonts inline, with no script and nothing from another
// host (its Content-Security-Policy says so to the browser), and the
// pieces the status page is made of. Words that come from data are
// escaped by whoever passes them in; the ones here are the page's own.
import {FONT_FACES} from './fonts.js';
import {STYLE} from './style.js';

/** @typedef {'ok' | 'warn' | 'bad' | 'paused' | 'run' | 'off' | 'none'} Tone */
/** @typedef {{tone: Tone, word: string}} Look how a part stands: its colour and shape, and its word */

// Only what the page itself holds: its inline styles and fonts. No
// form-action: once the Access session has run out, Access answers a
// button's POST with a redirect to its login, on another host, which
// form-action would block without a word.
const CSP = "default-src 'none'; style-src 'unsafe-inline'; font-src data:; base-uri 'none'; frame-ancestors 'none'";

/** @param {string} s */
export const escapeHtml = (s) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/**
 * A page of the updater's: `body` is HTML, escaped where it must be.
 * @param {string} body
 * @param {number} [status]
 * @param {Record<string, string>} [headers]
 */
export const page = (body, status = 200, headers = {}) => new Response(`<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="dark">
<title>Army updater</title>
<style>${FONT_FACES}
${STYLE}</style></head>
<body>
<div class="wrap">
<header class="top"><h1 class="brand">Army<b><span class="vh"> </span>Updater</b></h1></header>
<main>
${body}
</main>
</div>
</body>
</html>
`, {status, headers: {'content-type': 'text/html; charset=utf-8', 'content-security-policy': CSP, ...headers}});

/** A tone's shape, beside its word (never alone: colour and shape both say it). @param {Tone} tone */
export const sig = (tone) => `<i class="sig ${tone}" aria-hidden="true"></i>`;
/** @param {Look} look */
export const tag = ({tone, word}) => `<span class="tag st-${tone}">${sig(tone)}${word}</span>`;

/**
 * A POST button: the form as the updater takes it, styled.
 * @param {'check' | 'rebuild' | 'pause' | 'resume'} action
 * @param {string} words
 * @param {'' | 'primary' | 'warn'} [kind]
 */
export const postButton = (action, words, kind = '') => `<form method="post" action="/${action}"><button class="btn${kind && ` ${kind}`}">${words}</button></form>`;
/** A report's link, by its id. @param {string} id */
export const reportLink = (id) => `<a href="/reports/${escapeHtml(id)}.json">${escapeHtml(id)}</a>`;
/** Buttons, and a note beside them. @param {string} buttons @param {string} [note] */
export const actions = (buttons, note) => `<div class="act">${buttons}${note ? `<p class="note">${note}</p>` : ''}</div>`;

/** Rows of a label and its value (HTML). @param {[string, string][]} rows */
export const facts = (rows) => `<dl class="facts">\n${rows.map(([label, value]) => `<div><dt class="lbl">${label}</dt><dd>${value}</dd></div>`).join('\n')}\n</dl>`;

// The tones that mark a panel's edge: it needs a look.
const EDGES = new Set(['warn', 'paused', 'bad']);
/**
 * A panel: its title, how its part stands, and what it holds (HTML).
 * @param {{id: string, title: string, look?: Look, body: string}} panel
 */
export const panel = ({id, title, look, body}) => `<section class="panel${look && EDGES.has(look.tone) ? ` edge-${look.tone}` : ''}" aria-labelledby="h-${id}">
<div class="ph"><h2 id="h-${id}">${title}</h2>${look ? tag(look) : ''}</div>
${body}
</section>`;

/** What a POST answers: what happened, and the way back. @param {string} body */
export const reply = (body) => `<section class="panel answer">
${body}
<p><a class="btn" href="/">Back to the status</a></p>
</section>`;
