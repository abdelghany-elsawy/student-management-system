#!/usr/bin/env bash
# One-shot deploy for the Cloudflare edition.
# Requires: CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID in the environment.
set -euo pipefail

: "${CLOUDFLARE_API_TOKEN:?set CLOUDFLARE_API_TOKEN}"
: "${CLOUDFLARE_ACCOUNT_ID:?set CLOUDFLARE_ACCOUNT_ID}"

cd "$(dirname "$0")/worker"

echo "==> 1/5 create D1 database (safe to re-run)"
npx wrangler d1 create student_saas || true

echo "==> 2/5 apply migrations"
npx wrangler d1 migrations apply student_saas --remote

echo "==> 3/5 deploy the worker"
npx wrangler deploy

echo "==> 4/5 build the web app"
cd ../web
npm install --no-audit --no-fund
API_URL="${API_URL:-$(grep -oE 'https://[^ ]+workers.dev' ../worker/wrangler.toml 2>/dev/null | head -1)}"
VITE_API_URL="${API_URL:-http://localhost:8787}/api/v1" npm run build

echo "==> 5/5 deploy to Pages"
npx wrangler pages deploy dist --project-name student-management-system

echo "Done. Check https://student-management-system.pages.dev and /api/v1/health"
