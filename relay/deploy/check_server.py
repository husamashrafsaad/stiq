# HISTORICAL / BREAK-GLASS ONLY: written for this box's PRE-hardened state (root
# login over password SSH, open firewall). The box is now key-auth-only +
# firewalled, so most of these scripts can no longer connect — kept for reference.
"""Check server state after deploy."""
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
    return out.read().decode("utf-8", errors="replace") + err.read().decode("utf-8", errors="replace")

print("=== stiq-relay service ===")
print(run("systemctl status stiq-relay --no-pager -l 2>&1 | head -30"))
print("=== Tor service ===")
print(run("systemctl status tor --no-pager | head -10"))
print("=== Listening ports ===")
print(run("ss -tlnp | grep -E '3334|9050|9001'"))
print("=== Relay log (last 20) ===")
print(run("journalctl -u stiq-relay -n 20 --no-pager 2>&1"))

client.close()
