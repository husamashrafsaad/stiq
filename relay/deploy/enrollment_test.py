"""
End-to-end enrollment test via ADB SOCKS forwarding.

Run this when the phone is connected via USB with the STIQ app already installed
and showing green "Connected via Tor".

Steps:
  1. Forwards the phone's TorService SOCKS proxy (port 9050) to local port 9050
  2. Tests the relay is reachable via the Tor hidden service
  3. Generates an invite code from the local organizer dashboard
  4. Prints instructions for the manual enrollment steps

Requirements:
  pip install requests[socks] websocket-client

Usage:
  python enrollment_test.py
"""
import subprocess
import sys
import time
import json
import urllib.request
import urllib.error
import socket

ADB = r"D:\Android\platform-tools\adb.exe"
RELAY_ONION = "3dfoj2ubybxzgbaphzqmd3nvpfrqdonn3pdtqd4amnmu4jegbunos7qd.onion"
ORGANIZER_URL = "http://localhost:7654"
SOCKS_PORT = 9050

def run(cmd, check=True):
    r = subprocess.run(cmd, capture_output=True, text=True)
    if check and r.returncode != 0:
        print(f"FAILED: {cmd}\n{r.stderr}")
        sys.exit(1)
    return r.stdout.strip()

def check_adb_device():
    out = run([ADB, "devices"])
    lines = [l for l in out.splitlines() if "\t" in l and "device" in l.split("\t")[1]]
    if not lines:
        print("ERROR: No ADB device found. Connect the phone and enable USB debugging.")
        sys.exit(1)
    print(f"ADB device: {lines[0].split(chr(9))[0]}")

def forward_socks():
    """Forward phone SOCKS port to local 9050."""
    run([ADB, "forward", f"tcp:{SOCKS_PORT}", f"tcp:{SOCKS_PORT}"])
    print(f"ADB forward: local:{SOCKS_PORT} → phone:{SOCKS_PORT} (TorService SOCKS)")

def test_relay_via_tor():
    """HTTP GET to the relay onion via SOCKS5 proxy. The relay serves a WebSocket
    upgrade endpoint; plain HTTP returns a 400 or similar, but a connection proves
    the relay is reachable."""
    try:
        import socks
        import socket as _socket

        socks.set_default_proxy(socks.SOCKS5, "127.0.0.1", SOCKS_PORT, rdns=True)
        _socket.socket = socks.socksocket

        req = urllib.request.Request(f"http://{RELAY_ONION}/")
        try:
            urllib.request.urlopen(req, timeout=60)
            print("Relay reachable (200 OK)")
            return True
        except urllib.error.HTTPError as e:
            # Any HTTP response (even 4xx) means the relay answered
            print(f"Relay reachable (HTTP {e.code} — expected for non-WS request)")
            return True
        except Exception as e:
            print(f"Relay NOT reachable: {e}")
            return False
    except ImportError:
        print("socks library not available — install: pip install requests[socks]")
        print("Skipping relay connectivity test.")
        return None

def check_organizer():
    """Verify the organizer dashboard is running."""
    try:
        with urllib.request.urlopen(f"{ORGANIZER_URL}/api/invites", timeout=3) as r:
            data = json.loads(r.read())
            print(f"Organizer dashboard: running ({len(data)} invite(s) generated)")
            return True
    except Exception:
        print(f"Organizer dashboard: NOT running at {ORGANIZER_URL}")
        print("  Start it with: cd issuer && node organizer-server.mjs")
        return False

def generate_invite():
    """POST to organizer to generate a fresh invite code."""
    import urllib.request
    req = urllib.request.Request(
        f"{ORGANIZER_URL}/api/invites",
        data=b"",
        method="POST",
        headers={"Content-Type": "application/json"}
    )
    try:
        with urllib.request.urlopen(req, timeout=3) as r:
            data = json.loads(r.read())
            code = data.get("code", "???")
            print(f"Generated invite code: {code}")
            return code
    except Exception as e:
        print(f"Could not generate invite: {e}")
        return None

def main():
    print("=" * 60)
    print("STIQ enrollment test")
    print("=" * 60)
    print()

    # 1. ADB device
    check_adb_device()

    # 2. Forward SOCKS
    forward_socks()
    print("Waiting 2s for forward to stabilise...")
    time.sleep(2)

    # 3. Test relay
    print()
    print("Testing relay via Tor hidden service (may take ~30s)...")
    relay_ok = test_relay_via_tor()

    # 4. Organizer
    print()
    organizer_ok = check_organizer()

    # 5. Generate invite
    invite_code = None
    if organizer_ok:
        invite_code = generate_invite()

    # 6. Summary + manual instructions
    print()
    print("=" * 60)
    print("RESULTS")
    print("=" * 60)
    relay_status = "OK" if relay_ok else ("SKIP" if relay_ok is None else "FAIL")
    print(f"  Relay via Tor:         {relay_status}")
    print(f"  Organizer dashboard:   {'OK' if organizer_ok else 'FAIL'}")
    print(f"  Invite code:           {invite_code or 'N/A'}")
    print()

    if relay_ok and organizer_ok and invite_code:
        print("MANUAL ENROLLMENT STEPS:")
        print(f"  1. Open the STIQ app on the phone")
        print(f"  2. Wait for green 'Connected via Tor' bar")
        print(f"  3. Enter invite code: {invite_code}")
        print(f"  4. Copy the request code (stiq:cred-req:1;...)")
        print(f"  5. Open http://localhost:7654 in your browser")
        print(f"  6. Paste request code → Sign → copy response code")
        print(f"  7. Paste response code back into the phone")
        print(f"  8. Set PIN + duress PIN → 'You're in.'")
        print()
        print("If enrollment succeeds, the relay is confirmed working end-to-end.")
    else:
        print("Fix the failures above before proceeding.")
        if not relay_ok:
            print()
            print("Relay unreachable. Check the server:")
            print("  1. Open Alibaba Cloud ECS console")
            print("  2. Connect → VNC, login as root / <see ops vault for the CURRENT console password>")
            print("  3. Paste relay/deploy/console_recovery.sh")

if __name__ == "__main__":
    main()
