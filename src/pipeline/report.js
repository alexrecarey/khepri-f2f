// What a buildArmy run says, as fetch-army prints it, the build fails with
// and the updater Worker's report says it: the problems that stopped the
// files, then the warnings. Each kind of problem is a heading with its
// count, a line per problem, and for some what to do (problemLines reads
// the problems back).

// How a problem's line starts, under its heading.
const ITEM = '  - ';
const list = (/** @type {string[]} */ items) => items.map((p) => `${ITEM}${p}`);

/**
 * @param {import('./buildArmy.js').BuiltArmy} built
 * @returns {{errors: string[], warnings: string[]}} `errors` is empty when the files were written
 */
export function builtReport(built) {
  const errors = [];
  const warnings = built.unresolved.length > 0 ? [`Unresolved names: ${built.unresolved.join(', ')}`] : [];
  if (built.problems.length > 0) {
    errors.push(`${built.problems.length} problem(s) the calculator can't take yet:`, ...list(built.problems),
      'For each one, teach the rules about it, or list a new value as known in src/rules/validateArmy.js.');
  }
  // A check that threw on this release: the data may be fine, the check can't tell.
  if (built.failed.length > 0) {
    errors.push(`${built.failed.length} check(s) could not run on this release:`, ...list(built.failed),
      'Fix each check for the release\'s new shape.');
  }
  for (const [lang, {problems, warnings: kept}] of Object.entries(built.languages)) {
    if (kept.length > 0) warnings.push(`${lang} names, kept in English for now:`, ...list(kept));
    if (problems.length > 0) errors.push(`${problems.length} problem(s) with the ${lang} names:`, ...list(problems));
  }
  return {errors: built.files ? [] : errors, warnings};
}

/**
 * The problems among the errors builtReport gave: the lines it listed
 * under a heading, without the headings (their counts) nor what to do; or
 * every line when it listed none: an error the build stopped with
 * instead ("The build stopped: ...", updater/check.js).
 * @param {string[]} errors
 */
export function problemLines(errors) {
  const items = errors.filter((line) => line.startsWith(ITEM));
  return items.length > 0 ? items : errors;
}
