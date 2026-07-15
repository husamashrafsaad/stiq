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
# ...and, for single-onion mode (RELAY_SINGLE_ONION, default 1 — W4):
#   • when stiq-base.conf is present: it carries BOTH HiddenServiceNonAnonymousMode 1 and
#     HiddenServiceSingleHopMode 1, AND SocksPort 0 (a partial/corrupt drop-in is a HARD fail —
#     tor may reject the config or silently run in a mixed, unintended mode)
#   • when stiq-base.conf is ABSENT: reported as informational (standard/--no-single-onion mode),
#     not a failure — that is a legitimate deliberate choice
#   • all THREE possible HiddenServiceDirs (relay, dashboard, SSH-recovery) that exist on this box
#     still have a published descriptor — a single-onion flip touching NOTHING about which onions
#     exist is exactly what should be true before/after toggling RELAY_SINGLE_ONION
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
#   Roll back single-onion mode (deliberate):
#       sudo bash deploy/stiq-up.sh --no-single-onion
#   See deploy/RUNBOOK_SINGLE_ONION.md for the full single-onion verify/flip/rollback procedure,
#   including the client-auth compatibility gate that MUST be checked on a throwaway HS before
#   relying on single-onion + RELAY_ONION_AUTH together on an existing community.
#   This check sits NEXT TO the EOL-tor apt-repo mitigation (stiq-up.sh step 1 /
#   relay/deploy/server-setup.sh) as the standing tor-health check for every
#   relay AND mirror box: an EOL tor here means both no PoW *and* the 30%
#   consensus-wedge outage class, so a non-zero exit is your early warning.
# =============================================================================
set -uo pipefail

RELAY_HS_DIR="${STIQ_RELAY_HS_DIR:-/var/lib/tor/stiq-relay}"
DASH_HS_DIR="${STIQ_DASH_HS_DIR:-/var/lib/tor/stiq-dashboard}"
SSH_HS_DIR="${STIQ_SSH_HS_DIR:-/var/lib/tor/stiq-ssh}"
RELAY_CONF="${STIQ_RELAY_TORRC:-/etc/tor/torrc.d/stiq-relay.conf}"
BASE_CONF="${STIQ_BASE_TORRC:-/etc/tor/torrc.d/stiq-base.conf}"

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

# SSH-over-Tor recovery onion is optional (added by add_ssh_hidden_service.sh / console_recovery.sh);
# only report when its dir exists — absence is not a failure (most boxes never add it).
if [[ -d "$SSH_HS_DIR" ]]; then
  if [[ -s "${SSH_HS_DIR}/hostname" ]]; then
    say "SSH-recovery onion descriptor: published."
  else
    warn "SSH-recovery onion dir exists but ${SSH_HS_DIR}/hostname is absent/empty."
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

# 6) Single-onion mode (RELAY_SINGLE_ONION, default 1, W4) — stiq-base.conf.
if [[ -f "$BASE_CONF" ]]; then
  SINGLE_ONION_MODE=on
  MISSING=""
  grep -q '^HiddenServiceNonAnonymousMode 1' "$BASE_CONF" || MISSING="${MISSING}HiddenServiceNonAnonymousMode "
  grep -q '^HiddenServiceSingleHopMode 1'    "$BASE_CONF" || MISSING="${MISSING}HiddenServiceSingleHopMode "
  grep -q '^SocksPort 0'                     "$BASE_CONF" || MISSING="${MISSING}SocksPort-0 "
  if [[ -n "$MISSING" ]]; then
    fail "single-onion drop-in ${BASE_CONF} exists but is missing: ${MISSING}— an incomplete/corrupt config (tor may reject it, or silently run in a mixed mode where some onions are single-hop and SocksPort is still open). Re-run: sudo bash deploy/stiq-up.sh"
    HARD_FAIL=1
  else
    say "single-onion mode: ENABLED (SocksPort 0, HiddenServiceNonAnonymousMode 1, HiddenServiceSingleHopMode 1)."
  fi
else
  SINGLE_ONION_MODE=off
  say "single-onion mode: OFF (standard, fully-anonymous-both-ways hidden service — ${BASE_CONF} absent; this is the --no-single-onion / RELAY_SINGLE_ONION=0 state)."
fi
echo "SINGLE_ONION_MODE=${SINGLE_ONION_MODE}"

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
