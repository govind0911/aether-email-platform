#!/usr/bin/env bash
# SANDBOX-ONLY: rebuild a local database from prisma/schema.prisma without Prisma's schema engine.
# Usage: PRISMA_INTERNALS_DIR=/tmp/ddl scripts/sandbox-db-reset.sh postgresql://aether:aether@localhost:5432/aether_test
set -euo pipefail
URL="${1:?database url required}"
node "$(dirname "$0")/sandbox-ddl.mjs" > /tmp/aether-schema.sql
psql "$URL" -v ON_ERROR_STOP=1 -q -f /tmp/aether-schema.sql
echo "applied $(grep -c '^CREATE TABLE' /tmp/aether-schema.sql) tables to ${URL##*/}"
