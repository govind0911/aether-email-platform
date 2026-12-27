#!/usr/bin/env bash
# SANDBOX-ONLY: (re)start local Postgres and Redis. Safe to run repeatedly.
service postgresql start >/dev/null 2>&1; for i in $(seq 1 20); do pg_isready -q && break; sleep 1; done
redis-cli ping >/dev/null 2>&1 || redis-server --daemonize yes >/dev/null 2>&1
sleep 1; pg_isready && redis-cli ping
