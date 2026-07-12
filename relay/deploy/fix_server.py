# HISTORICAL / BREAK-GLASS ONLY: written for this box's PRE-hardened state (root
# login over password SSH, open firewall). The box is now key-auth-only +
# firewalled, so most of these scripts can no longer connect — kept for reference.
"""Fix Tor config and diagnose relay startup."""
import paramiko, sys, io, time

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding="utf-8", errors="replace")

HOST = "43.98.175.213"
PASSWORD = sys.argv[1]

client = paramiko.SSHClient()
client.set_missing_host_key_policy(paramiko.AutoAddPolicy())
client.connect(HOST, username="root", password=PASSWORD, timeout=30)

def run(cmd, fatal=False):
    _, out, err = client.exec_command(cmd)
    rc = out.channel.recv_exit_status()
    o = (out.read() + err.read()).decode("utf-8", errors="replace")
    if o.strip(): print(o)
    if rc != 0 and fatal:
        print(f"FAILED exit {rc}")
        sys.exit(rc)
    return o, rc

# 1. Show what's in the torrc.d drop-in
print("=== /etc/tor/torrc.d/ ===")
run("ls /etc/tor/torrc.d/ && cat /etc/tor/torrc.d/*.conf 2>&1")

# 2. Show the HiddenService block in the main torrc
print("\n=== main torrc hidden service lines ===")
run("grep -n 'HiddenService' /etc/tor/torrc")

# 3. Fix: consolidate hidden service config into a single clean drop-in
#    Remove orphaned HiddenServiceDir from main torrc
print("\n=== Fixing torrc ===")
run(r"sed -i '/^HiddenServiceDir \/var\/lib\/tor\/stiq_relay\//d' /etc/tor/torrc")
# Write a complete, correct drop-in
run("""cat > /etc/tor/torrc.d/stiq-relay.conf << 'TOREOF'
HiddenServiceDir /var/lib/tor/stiq_relay/
HiddenServicePort 80 127.0.0.1:3334
TOREOF""")
print("torrc.d/stiq-relay.conf written")

# 4. Verify torrc parses cleanly
print("\n=== tor verify-config ===")
run("tor --defaults-torrc /usr/share/tor/tor-service-defaults-torrc -f /etc/tor/torrc --RunAsDaemon 0 --verify-config 2>&1")

# 5. Diagnose relay — run it directly as stiq user to capture stderr
print("\n=== relay direct run (stderr) ===")
run("timeout 3 sudo -u stiq /usr/local/bin/stiq-relay 2>&1; true")

# 6. Check config.json
print("\n=== relay config ===")
run("cat /etc/stiq-relay/config.json")

client.close()
