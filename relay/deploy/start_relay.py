# HISTORICAL / BREAK-GLASS ONLY: written for this box's PRE-hardened state (root
# login over password SSH, open firewall). The box is now key-auth-only +
# firewalled, so most of these scripts can no longer connect — kept for reference.
"""Fix ownership, start relay, restart Tor, smoke test."""
import paramiko, sys, io, time

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding="utf-8", errors="replace")

HOST = "43.98.175.213"
PASSWORD = sys.argv[1]

client = paramiko.SSHClient()
client.set_missing_host_key_policy(paramiko.AutoAddPolicy())
client.connect(HOST, username="root", password=PASSWORD, timeout=30)

def run(cmd, fatal=True):
    _, out, err = client.exec_command(cmd)
    rc = out.channel.recv_exit_status()
    o = (out.read() + err.read()).decode("utf-8", errors="replace")
    if o.strip(): print(o)
    if rc != 0 and fatal:
        print(f"FAILED exit {rc}"); sys.exit(rc)
    return o, rc

# Fix ownership
print("=== Fixing data dir ownership ===")
run("chown -R stiq:stiq /var/lib/stiq-relay && mkdir -p /var/lib/stiq-relay/data && chown stiq:stiq /var/lib/stiq-relay/data")
run("ls -la /var/lib/stiq-relay/")

# Reset the failed service counter and start
print("\n=== Starting relay ===")
run("systemctl reset-failed stiq-relay")
run("systemctl start stiq-relay")
time.sleep(2)
run("systemctl status stiq-relay --no-pager | head -15", fatal=False)
run("ss -tlnp | grep 3334", fatal=False)

# Restart Tor
print("\n=== Restarting Tor ===")
run("systemctl restart tor@default", fatal=False)
time.sleep(3)
run("systemctl status tor@default --no-pager | head -10", fatal=False)

# Check onion hostname
print("\n=== Onion hostname ===")
run("cat /var/lib/tor/stiq-relay/hostname 2>/dev/null || cat /var/lib/tor/stiq_relay/hostname 2>/dev/null || echo 'hostname file not found'", fatal=False)

# Smoke test
print("\n=== Smoke test (HTTP to relay) ===")
run("curl -sf --max-time 3 http://127.0.0.1:3334/ 2>&1 || echo 'WebSocket upgrade required (expected)'", fatal=False)

print("\nDone.")
client.close()
