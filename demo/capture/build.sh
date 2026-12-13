#!/bin/bash
# Builds the app as it is now into DEMO_WORK, away from the repo's own out/.
set -euo pipefail
cd "$(dirname "$0")/../.."; : "${DEMO_WORK:?set DEMO_WORK to a folder outside the repo}"
mkdir -p "$DEMO_WORK/app"; rm -rf "$DEMO_WORK/app/out"; npx electron-vite build --outDir "$DEMO_WORK/app/out" --logLevel warn
