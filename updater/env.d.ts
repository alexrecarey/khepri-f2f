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
  // The queue "Check now" asks on (its producer binding).
  CHECKS: {send(body: string): Promise<void>};
  // vars: the Access team's domain and the application's AUD tag (access.js).
  ACCESS_TEAM: string;
  ACCESS_AUD: string;
  // A secret: main's Workers Builds deploy hook, the URL "Rebuild now" POSTs
  // to (deploy.js). Unset until it is put; never logged or shown.
  DEPLOY_HOOK?: string;
}

declare module 'cloudflare:email' {
  export class EmailMessage {
    constructor(from: string, to: string, raw: string);
  }
}
