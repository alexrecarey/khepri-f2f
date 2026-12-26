import {useEffect, useMemo, useRef, useState} from 'react';
import {nextRequest, replyCounts} from './latestRequest.js';
import {paramsKey} from './params.js';

// The dice engine, running in a Web Worker. Recalculates `params` whenever
// they change; null params (a matchup without both troopers) calculate
// nothing. The worker holds calculations until the engine has loaded.
//
// Each request carries an id and only the reply to the newest one counts:
// an older reply arriving late would show (and let you save) the odds of a
// setup that is no longer on screen (latestRequest.js).
//
// `status` is a message for the screen, as a src/i18n key and its params.
/** Where the engine is at, as a src/i18n key and its params.
 * @typedef {{key: string, params?: Record<string, unknown>}} EngineStatus */

/**
 * @param {import('../types.js').Params | null} params
 * @returns {{result: import('../types.js').EngineResult | null, status: EngineStatus, pending: boolean}}
 */
export default function useEngine(params) {
  const [result, setResult] = useState(/** @type {import('../types.js').EngineResult | null} */ (null));
  const [status, setStatus] = useState(/** @type {EngineStatus} */ ({key: 'engine.loading'}));
  // A calculation is on its way: the old numbers stay up, shimmering.
  const [pending, setPending] = useState(params != null);
  const workerRef = useRef(/** @type {Worker | null} */ (null));
  const latest = useRef(0);

  useEffect(() => {
    const worker = new Worker(new URL('./worker.js', import.meta.url), {type: 'module'});
    worker.onmessage = (msg) => {
      const {command, value, requestId} = msg.data;
      if (command === 'status') {
        if (value === 'error') {
          setPending(false);
          setStatus({key: 'engine.startFailed', params: {error: msg.data.description}});
        }
        return;
      }
      if (!replyCounts(latest.current, requestId)) return;
      setPending(false);
      if (command === 'result') {
        setResult(value);
        setStatus({key: 'engine.done', params: {ms: msg.data.elapsed, rolls: msg.data.totalRolls}});
      } else if (command === 'error') {
        setStatus({key: 'engine.failed', params: {error: value}});
      }
    };
    worker.onerror = (error) => {
      setPending(false);
      setStatus({key: 'engine.workerError', params: {error: error.message}});
    };
    worker.postMessage({command: 'init'});
    workerRef.current = worker;
    return () => worker.terminate();
  }, []);

  const key = params == null ? null : paramsKey(params);
  useEffect(() => {
    // Null params send nothing, but whatever is in flight no longer counts.
    const {id, send} = nextRequest(latest.current, key);
    latest.current = id;
    setPending(send);
    if (send) workerRef.current?.postMessage({command: 'calculate', data: params, requestId: id});
  }, [key]);

  return useMemo(() => ({result, status, pending}), [result, status, pending]);
}
