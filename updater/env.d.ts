// What the updater touches of the Workers runtime and its bindings
// (wrangler.jsonc here), declared for `yarn typecheck` as worker/env.d.ts
// does for the site's Worker, under names of their own.

/** The parts of the R2 bucket binding (ARMY) armyBucket uses. */
interface ArmyR2Bucket {
  get(key: string): Promise<{text(): Promise<string>; etag: string} | null>;
  // Null, and nothing written, when onlyIf fails.
  put(key: string, value: string, options?: {httpMetadata?: {contentType?: string}; onlyIf?: {etagMatches?: string; etagDoesNotMatch?: string}}): Promise<{etag: string} | null>;
  list(options: {prefix?: string; delimiter?: string; cursor?: string}): Promise<{delimitedPrefixes: string[]; truncated: boolean; cursor?: string}>;
}

/** The updater's bindings. */
interface UpdaterEnv {
  ARMY: ArmyR2Bucket;
  REPORT_EMAIL: {send(message: unknown): Promise<void>};
  // vars: the address on the zone the reports come from.
  REPORT_FROM: string;
  // A secret: who they go to.
  REPORT_TO: string;
  // The queue "Check now" and "Make live" ask on (its producer binding):
  // a make sends itself again, delayed, while the check's lock is held.
  CHECKS: {send(body: unknown, options?: {delaySeconds?: number}): Promise<void>};
  // vars: the Access team's domain and the application's AUD tag (access.js).
  ACCESS_TEAM: string;
  ACCESS_AUD: string;
  // A secret: main's Workers Builds deploy hook, the URL a check that makes a
  // release live and "Rebuild now" POST to (deploy.js). Unset until it is
  // put, when auto-live holds every release; never logged or shown.
  DEPLOY_HOOK?: string;
  // The Worker's version (wrangler.jsonc version_metadata): its id is new
  // with each deploy and each secret put (recheck.js). Optional, so that
  // a config without it is read as no version known, never a throw.
  CF_VERSION_METADATA?: {id: string; tag: string; timestamp: string};
}

declare module 'cloudflare:email' {
  export class EmailMessage {
    constructor(from: string, to: string, raw: string);
  }
}
