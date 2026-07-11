#!/usr/bin/env bash
# =============================================================================
# tor_defense_check.sh — standing onion-defense health check for a STIQ relay
# (or any federated mirror — a mirror is just another stiq-up.sh relay box).
#
# Diagnostic ONLY: side-effect-free, no restarts, no daemons. Safe to run by
# hand, from stiq-up.sh as a post-deploy check, or from cron/monitoring.
#
# It asserts, for the onion PoW + intro-DoS hardening (T5):
#   • tor version >= 0.4.8   (older tor cannot solve the onion-service PoW puzzle)
#   • the equix 'pow' module is present (HiddenServicePoWDefensesEnabled needs it)
#   • tor --verify-config passes
#   • the relay (and, when present, dashboard) onion descriptor has published
#   • a silent-downgrade guard: the pow module is present but the live drop-in
#     carries NO HiddenServicePoWDefensesEnabled line
#
# Exit 0 = all HARD defenses healthy (PoW may be a soft WARN when the module is
# absent). Non-zero = an actionable failure (tor missing, verify-config fail, or
# the onion descriptor missing).
#
# ── Runbook ──────────────────────────────────────────────────────────────────
#   Confirm PoW is active:
#       tor --list-modules            # expect: pow: yes
#       grep HiddenServicePoWDefensesEnabled /etc/tor/torrc.d/stiq-relay.conf
#   Roll back to IntroDoS-only (deliberate):
#       STIQ_RELAY_POW_DEFENSE=0 bash deploy/stiq-up.sh
#   This check sits NEXT TO the EOL-tor apt-repo mitigation (stiq-up.sh step 1 /
#   relay/deploy/server-setup.sh) as the standing tor-health check for every
#   relay AND mirror box: an EOL tor here means both no PoW *and* the 30%
#   consensus-wedge outage class, so a non-zero exit is your early warning.
# =============================================================================
set -uo pipefail

RELAY_HS_DIR="${STIQ_RELAY_HS_DIR:-/var/lib/tor/stiq-relay}"
DASH_HS_DIR="${STIQ_DASH_HS_DIR:-/var/lib/tor/stiq-dashboard}"
RELAY_CONF="${STIQ_RELAY_TORRC:-/etc/tor/torrc.d/stiq-relay.conf}"

say()  { printf '\033[1;36m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[!]\033[0m %s\n' "$*" >&2; }
fail() { printf '\033[1;31mFAIL:\033[0m %s\n' "$*" >&2; }

HARD_FAIL=0
SOFT_WARN=0

# 1) tor version >= 0.4.8 (pure sort -V compare — no bc/awk float math).
if ! command -v tor >/dev/null 2>&1; then
  fail "tor is not installed / not on PATH."
  echo "TOR_VERSION=missing"
  exit 1
fi
VER="$(tor --version 2>/dev/null | grep -oE '[0-9]+\.[0-9]+\.[0-9]+' | head -1)"
if [[ -z "$VER" ]]; then
  warn "could not parse a tor version from 'tor --version'."
  echo "TOR_VERSION=unknown"
  SOFT_WARN=1
else
  echo "TOR_VERSION=${VER}"
  # VER >= 0.4.8  iff  sort -V of {VER, 0.4.8} puts 0.4.8 first.
  if [[ "$(printf '%s\n0.4.8\n' "$VER" | sort -V | head -1)" == "0.4.8" ]]; then
    say "tor ${VER} >= 0.4.8 (solves onion-service PoW transparently)."
  else
    fail "tor ${VER} is < 0.4.8 — it cannot solve the onion-service PoW puzzle and may be EOL (consensus-wedge risk). Install tor from the Tor Project apt repo."
    HARD_FAIL=1
  fi
fi

# 2) equix 'pow' module present?
if tor --list-modules 2>/dev/null | grep -qiE '^pow:[[:space:]]*yes'; then
  POW_MODULE=yes
  say "equix pow module: present."
else
  POW_MODULE=no
  warn "equix 'pow' module ABSENT — the onion runs IntroDoS-only (HiddenServicePoWDefensesEnabled would refuse to start). Install tor from the Tor Project apt repo to enable onion PoW."
  SOFT_WARN=1
fi
echo "POW_MODULE=${POW_MODULE}"

# 3) tor --verify-config
if tor --verify-config >/dev/null 2>&1; then
  VERIFY_CONFIG=ok
  say "tor --verify-config: ok."
else
  VERIFY_CONFIG=fail
  fail "tor --verify-config FAILED — the tor config is invalid; the onion may not come up. Inspect /etc/tor/torrc and /etc/tor/torrc.d."
  HARD_FAIL=1
fi
echo "VERIFY_CONFIG=${VERIFY_CONFIG}"

# 4) relay onion descriptor published (hostname file exists + non-empty)
if [[ -s "${RELAY_HS_DIR}/hostname" ]]; then
  RELAY_ONION_DESCRIPTOR=published
  say "relay onion descriptor: published ($(cat "${RELAY_HS_DIR}/hostname" 2>/dev/null))."
else
  RELAY_ONION_DESCRIPTOR=missing
  fail "relay onion descriptor MISSING (${RELAY_HS_DIR}/hostname absent/empty) — the community onion is not reachable. Check: journalctl -u tor@default."
  HARD_FAIL=1
fi
echo "RELAY_ONION_DESCRIPTOR=${RELAY_ONION_DESCRIPTOR}"

# Dashboard onion is optional (DASHBOARD_ONION); only report when its dir exists.
if [[ -d "$DASH_HS_DIR" ]]; then
  if [[ -s "${DASH_HS_DIR}/hostname" ]]; then
    say "dashboard onion descriptor: published."
  else
    warn "dashboard onion dir exists but ${DASH_HS_DIR}/hostname is absent/empty."
    SOFT_WARN=1
  fi
fi

# 5) Silent-downgrade detector: module present but the live drop-in lacks the PoW directive.
if [[ "$POW_MODULE" == "yes" && -f "$RELAY_CONF" ]]; then
  if ! grep -q '^HiddenServicePoWDefensesEnabled' "$RELAY_CONF"; then
    warn "the equix pow module is present but ${RELAY_CONF} carries NO HiddenServicePoWDefensesEnabled line (silent downgrade to IntroDoS-only?). Re-run stiq-up.sh with STIQ_RELAY_POW_DEFENSE=1."
    SOFT_WARN=1
  fi
fi

# Summary + exit code.
if [[ "$HARD_FAIL" == "1" ]]; then
  fail "onion defenses: one or more HARD checks failed (see above)."
  exit 1
elif [[ "$SOFT_WARN" == "1" ]]; then
  warn "onion defenses: PASS with warnings (PoW may be degraded to IntroDoS-only — review above)."
  exit 0
else
  say "onion defenses: PASS (tor >=0.4.8, pow module, verify-config ok, onion published)."
  exit 0
fi
