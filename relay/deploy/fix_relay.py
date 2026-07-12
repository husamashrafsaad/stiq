# HISTORICAL / BREAK-GLASS ONLY: written for this box's PRE-hardened state (root
# login over password SSH, open firewall). The box is now key-auth-only +
# firewalled, so most of these scripts can no longer connect — kept for reference.
"""Run relay directly with debug logging to capture the crash reason."""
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
        print(f"FAILED exit {rc}"); sys.exit(rc)
    return o, rc

# Check directory permissions
print("=== permissions ===")
run("ls -la /var/lib/stiq-relay/ /etc/stiq-relay/")

# Run relay with debug env + config path set explicitly, as the stiq user
print("\n=== relay debug run ===")
run("STIQ_RELAY_CONFIG=/etc/stiq-relay/config.json STIQ_RELAY_DEBUG_LOG=1 timeout 5 sudo -u stiq env STIQ_RELAY_CONFIG=/etc/stiq-relay/config.json STIQ_RELAY_DEBUG_LOG=1 /usr/local/bin/stiq-relay 2>&1; true")

# If that's too complex for sudo env forwarding, use su -s
print("\n=== relay via su ===")
run(r"""su -s /bin/sh stiq -c 'STIQ_RELAY_CONFIG=/etc/stiq-relay/config.json STIQ_RELAY_DEBUG_LOG=1 /usr/local/bin/stiq-relay' 2>&1 &
sleep 3 && kill %1 2>/dev/null; wait""")

client.close()
