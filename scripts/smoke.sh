#!/usr/bin/env bash
# HTTP smoke test against a running server (npm run start). Needs a local dev database.
set -u
BASE="${APP_URL:-http://localhost:3000}"
TOKEN="$(npx tsx scripts/mint-session.ts)"
pass=0; fail=0
check() { # name expected actual
  if [ "$2" = "$3" ]; then echo "PASS  $1 ($3)"; pass=$((pass+1)); else echo "FAIL  $1 expected $2 got $3"; fail=$((fail+1)); fi
}
code() { curl -s -o /dev/null -w '%{http_code}' "$@"; }

check "GET /login is public"                 200 "$(code $BASE/login)"
check "GET / without session redirects"      307 "$(code $BASE/)"
check "GET /settings without session redirects" 307 "$(code $BASE/settings)"
check "GET / with session"                   200 "$(code -H "Cookie: aether_session=$TOKEN" $BASE/)"
check "GET /settings with session"           200 "$(code -H "Cookie: aether_session=$TOKEN" $BASE/settings)"
check "GET /sheets without session redirects" 307 "$(code $BASE/sheets)"
check "GET /sheets with session"             200 "$(code -H "Cookie: aether_session=$TOKEN" $BASE/sheets)"
check "GET /api/google/connect without session redirects" 307 "$(code "$BASE/api/google/connect?purpose=sheets")"
check "POST /api/sheets/sources without session" 401 "$(code -X POST -H "Origin: $BASE" -H "Content-Type: application/json" -d "{}" $BASE/api/sheets/sources)"
check "GET /contacts without session redirects" 307 "$(code $BASE/contacts)"
check "GET /contacts with session" 200 "$(code -H "Cookie: aether_session=$TOKEN" $BASE/contacts)"
check "GET /templates without session redirects" 307 "$(code $BASE/templates)"
check "GET /templates with session" 200 "$(code -H "Cookie: aether_session=$TOKEN" $BASE/templates)"
check "GET /ai-studio without session redirects" 307 "$(code $BASE/ai-studio)"
check "GET /ai-studio with session" 200 "$(code -H "Cookie: aether_session=$TOKEN" $BASE/ai-studio)"
check "GET /api/contacts without session" 401 "$(code $BASE/api/contacts)"
check "POST /api/email/test without session" 401 "$(code -X POST -H "Origin: $BASE" $BASE/api/email/test)"
check "GET /api/google/connect?purpose=gmail without session redirects" 307 "$(code "$BASE/api/google/connect?purpose=gmail")"
check "GET /api/ai/status without session" 401 "$(code $BASE/api/ai/status)"
check "GET /api/contacts with session" 200 "$(code -H "Cookie: aether_session=$TOKEN" $BASE/api/contacts)"
check "GET /campaigns without session redirects" 307 "$(code $BASE/campaigns)"
check "GET /campaigns with session" 200 "$(code -H "Cookie: aether_session=$TOKEN" $BASE/campaigns)"
check "GET /activity without session redirects" 307 "$(code $BASE/activity)"
check "GET /activity with session" 200 "$(code -H "Cookie: aether_session=$TOKEN" $BASE/activity)"
check "GET /api/campaigns without session" 401 "$(code $BASE/api/campaigns)"
check "GET /api/campaigns with session" 200 "$(code -H "Cookie: aether_session=$TOKEN" $BASE/api/campaigns)"
check "GET /campaigns/<unknown id> is 404" 404 "$(code -H "Cookie: aether_session=$TOKEN" $BASE/campaigns/00000000-0000-4000-8000-000000000000)"
check "GET /unsubscribe/<bad token> is public" 200 "$(code $BASE/unsubscribe/not-a-token)"
check "POST /api/unsubscribe/<bad token> is rejected" 400 "$(code -X POST $BASE/api/unsubscribe/not-a-token)"
check "GET /api/queue/status without session" 401 "$(code $BASE/api/queue/status)"
check "POST /api/email/replies without session" 401 "$(code -X POST -H "Origin: $BASE" $BASE/api/email/replies)"
check "GET / with forged session redirects"  307 "$(code -H 'Cookie: aether_session=forged.token.value' $BASE/)"
check "PATCH /api/settings without session"  401 "$(code -X PATCH -H "Origin: $BASE" -H 'Content-Type: application/json' -d '{"timezone":"UTC"}' $BASE/api/settings)"
check "PATCH /api/settings cross-origin"     403 "$(code -X PATCH -H 'Origin: https://evil.example' -H "Cookie: aether_session=$TOKEN" -H 'Content-Type: application/json' -d '{"timezone":"UTC"}' $BASE/api/settings)"
check "PATCH /api/settings invalid timezone" 400 "$(code -X PATCH -H "Origin: $BASE" -H "Cookie: aether_session=$TOKEN" -H 'Content-Type: application/json' -d '{"timezone":"Mars/Olympus"}' $BASE/api/settings)"
check "PATCH /api/settings valid"            200 "$(code -X PATCH -H "Origin: $BASE" -H "Cookie: aether_session=$TOKEN" -H 'Content-Type: application/json' -d '{"timezone":"Europe/Berlin"}' $BASE/api/settings)"
check "GET /api/auth/google/login unconfigured redirects" 307 "$(code $BASE/api/auth/google/login)"
check "POST /api/auth/logout cross-origin"   403 "$(code -X POST -H 'Origin: https://evil.example' $BASE/api/auth/logout)"
check "POST /api/auth/logout"                303 "$(code -X POST -H "Origin: $BASE" -H "Cookie: aether_session=$TOKEN" $BASE/api/auth/logout)"
check "callback without state rejected"      307 "$(code "$BASE/api/auth/google/callback?code=x&state=y")"
loc=$(curl -s -o /dev/null -w '%{redirect_url}' "$BASE/api/auth/google/callback?code=x&state=y")
check "callback redirects to invalid_state"  "$BASE/login?error=invalid_state" "$loc"
body=$(curl -s $BASE/login)
echo "$body" | grep -q "Setup required" && echo "PASS  /login shows setup panel when Google is unconfigured" && pass=$((pass+1)) || { echo "FAIL  setup panel missing"; fail=$((fail+1)); }
echo "$body" | grep -q "GOOGLE_CLIENT_SECRET" && echo "$body" | grep -q "$(grep ^SESSION_SECRET .env | cut -d= -f2- | cut -c1-12)" && { echo "FAIL  secret leaked in HTML"; fail=$((fail+1)); } || { echo "PASS  no secret values in HTML"; pass=$((pass+1)); }
echo "passed=$pass failed=$fail"; [ "$fail" = 0 ]
