# HISTORICAL / BREAK-GLASS ONLY: written for this box's PRE-hardened state (root
# login over password SSH, open firewall). The box is now key-auth-only +
# firewalled, so most of these scripts can no longer connect — kept for reference.
"""Diagnose relay + Tor failures."""
import paramiko, sys, io

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding="utf-8", errors="replace")

HOST = "43.98.175.213"
PASSWORD = sys.argv[1]

client = paramiko.SSHClient()
client.set_missing_host_key_policy(paramiko.AutoAddPolicy())
client.connect(HOST, username="root", password=PASSWORD, timeout=30)

def run(cmd):
    _, out, err = client.exec_command(cmd)
    out.channel.recv_exit_status()
    return (out.read() + err.read()).decode("utf-8", errors="replace")

print("=== relay journal ===")
print(run("journalctl -u stiq-relay -n 40 --no-pager 2>&1"))

print("=== relay config ===")
print(run("cat /etc/stiq-relay/config.json"))

print("=== relay test run ===")
print(run("sudo -u stiq /usr/local/bin/stiq-relay 2>&1 &; sleep 2; kill %1 2>/dev/null; echo done"))

print("=== torrc (hidden service section) ===")
print(run("tail -20 /etc/tor/torrc"))

print("=== tor verify-config ===")
print(run("tor --defaults-torrc /usr/share/tor/tor-service-defaults-torrc -f /etc/tor/torrc --RunAsDaemon 0 --verify-config 2>&1"))

client.close()
