# HISTORICAL / BREAK-GLASS ONLY: written for this box's PRE-hardened state (root
# login over password SSH, open firewall). The box is now key-auth-only +
# firewalled, so most of these scripts can no longer connect — kept for reference.
"""Finalize deploy: verify config, enable+start relay, fix Tor, smoke test."""
import paramiko, sys, io

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding="utf-8", errors="replace")

HOST = "43.98.175.213"
PASSWORD = sys.argv[1]

client = paramiko.SSHClient()
client.set_missing_host_key_policy(paramiko.AutoAddPolicy())
client.connect(HOST, username="root", password=PASSWORD, timeout=30)

def run(cmd, fatal=True):
    print(f"$ {cmd}")
    _, out, err = client.exec_command(cmd)
    rc = out.channel.recv_exit_status()
    o = out.read().decode("utf-8", errors="replace")
    e = err.read().decode("utf-8", errors="replace")
    if o.strip(): print(o)
    if e.strip(): print(e)
    if rc != 0 and fatal:
        print(f"FAILED (exit {rc})")
        sys.exit(rc)
    return o, rc

# Check what's already in place
run("ls -la /usr/local/bin/stiq-relay /etc/stiq-relay/config.json /etc/systemd/system/stiq-relay.service", fatal=False)

# Check Tor config
run("grep -n 'HiddenService\\|SocksPort' /etc/tor/torrc | head -20", fatal=False)

# Fix torrc if needed: ensure HiddenServicePort points to 3334 (not 8080)
run("sed -i 's/HiddenServicePort 80 127\\.0\\.0\\.1:8080/HiddenServicePort 80 127.0.0.1:3334/' /etc/tor/torrc", fatal=False)

# Enable and start relay
run("systemctl daemon-reload")
run("systemctl enable stiq-relay")
run("systemctl start stiq-relay")

# Wait and check
import time; time.sleep(3)
run("systemctl status stiq-relay --no-pager -l | head -20", fatal=False)

# Check port 3334 is listening
run("ss -tlnp | grep 3334", fatal=False)

# Restart Tor to pick up torrc changes
run("systemctl restart tor@default || systemctl restart tor", fatal=False)

import time; time.sleep(3)
run("systemctl status tor@default --no-pager | head -15", fatal=False)

# Smoke test relay
print("\n=== Smoke test ===")
out, _ = run("curl -sf --max-time 5 http://127.0.0.1:3334/ 2>&1 || echo 'curl failed (may need ws upgrade)'", fatal=False)

print("\nDone.")
client.close()
