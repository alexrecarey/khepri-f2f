#!/usr/bin/env bash
# Waits for the Cloudflare preview of the pushed HEAD commit and prints its URL.
# Workers Builds builds every pushed branch; scripts/preview-url.mjs reads its
# check run on the commit. Needs neither gh nor a token.
exec node "$(dirname "$0")/preview-url.mjs"
