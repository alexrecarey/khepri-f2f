// Which reply of the engine counts (useEngine.js), as pure functions so
// the rule is tested without a worker (latestRequest.test.mjs). Every change
// of the params is a new request with the next id; null params (a matchup
// that isn't complete: a side empty, or its army data version still
// loading) are one too and send nothing, which cancels the request in
// flight. Only the reply to the newest request counts: an older reply
// arriving late would show (and let you save) the odds of a setup that is
// no longer on screen, another version's included.

/**
 * The request for a change of the params (their paramsKey, null for none):
 * its id, and whether it goes to the worker.
 * @param {number} latest the newest request's id so far
 * @param {string | null} key
 * @returns {{id: number, send: boolean}}
 */
export const nextRequest = (latest, key) => ({id: latest + 1, send: key !== null});

/**
 * Whether a reply counts: it answers the newest request.
 * @param {number} latest
 * @param {number} requestId the reply's
 */
export const replyCounts = (latest, requestId) => requestId === latest;
