#!/usr/bin/env bash
# Runs the three background processes (Sheets sync worker, email worker, scheduler) together.
# On SIGTERM/SIGINT each one is asked to finish its current job and shut down cleanly.
# If any process dies, the others are stopped and this script exits non-zero so the platform (Docker, Railway, systemd) restarts it.
set -u
cd "$(dirname "$0")/.."
TSX="node_modules/.bin/tsx"   # called directly (not via npx) so signals reach the workers
[ -x "$TSX" ] || { echo "tsx not found. Run: npm install" >&2; exit 1; }

"$TSX" workers/sheets-sync-worker.ts & p1=$!
"$TSX" workers/email-worker.ts & p2=$!
"$TSX" workers/queue-scheduler.ts & p3=$!

stop() { kill -TERM $p1 $p2 $p3 2>/dev/null; wait; }
trap 'stop; exit 0' TERM INT
wait -n
code=$?
stop
exit $code
