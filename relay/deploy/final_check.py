# HISTORICAL / BREAK-GLASS ONLY: written for this box's PRE-hardened state (root
# login over password SSH, open firewall). The box is now key-auth-only +
# firewalled, so most of these scripts can no longer connect — kept for reference.
"""Final state check: relay + Tor + onion reachability."""
import paramiko, sys, io, time

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding="utf-8", errors="replace")
client = paramiko.SSHClient()
client.set_missing_host_key_policy(paramiko.AutoAddPolicy())
client.connect("43.98.175.213", username="root", password=sys.argv[1], timeout=30)

def run(cmd):
    _, out, err = client.exec_command(cmd)
    out.channel.recv_exit_status()
    return (out.read() + err.read()).decode("utf-8", errors="replace")

print("stiq-relay:", run("systemctl is-active stiq-relay").strip())
print("tor@default:", run("systemctl is-active tor@default").strip())
print("port 3334:", run("ss -tlnp | grep 3334").strip())
print("onion:", run("cat /var/lib/tor/stiq_relay/hostname").strip())
print("relay HTTP:", run("curl -sf --max-time 3 -o /dev/null -w '%{http_code}' http://127.0.0.1:3334/ 2>&1 || echo 'no response'").strip())
client.close()
