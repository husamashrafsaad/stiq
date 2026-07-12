# HISTORICAL / BREAK-GLASS ONLY: written for this box's PRE-hardened state (root
# login over password SSH, open firewall). The box is now key-auth-only +
# firewalled, so most of these scripts can no longer connect — kept for reference.
"""Diagnose and fix Tor startup failure."""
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
    return o, rc

print("=== Tor journal (last 30) ===")
run("journalctl -u tor@default -n 30 --no-pager 2>&1")

print("\n=== Tor hidden service dirs ===")
run("ls -la /var/lib/tor/ 2>&1")

print("\n=== stiq-relay.conf ===")
run("cat /etc/tor/torrc.d/stiq-relay.conf")

# Fix: ensure the hidden service dir exists and is owned by debian-tor
print("\n=== Fixing hidden service dir ownership ===")
run("mkdir -p /var/lib/tor/stiq-relay && chown debian-tor:debian-tor /var/lib/tor/stiq-relay && chmod 700 /var/lib/tor/stiq-relay")
run("ls -la /var/lib/tor/ | grep stiq")

print("\n=== Restarting Tor ===")
run("systemctl restart tor@default", fatal=False)
time.sleep(4)
run("systemctl status tor@default --no-pager | head -15", fatal=False)

print("\n=== Onion hostname ===")
run("cat /var/lib/tor/stiq-relay/hostname 2>/dev/null || cat /var/lib/tor/stiq_relay/hostname 2>/dev/null || echo 'not yet'")

print("\nDone.")
client.close()
