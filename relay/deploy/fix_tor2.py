# HISTORICAL / BREAK-GLASS ONLY: written for this box's PRE-hardened state (root
# login over password SSH, open firewall). The box is now key-auth-only +
# firewalled, so most of these scripts can no longer connect — kept for reference.
"""Fix torrc.d file permissions so debian-tor can read it."""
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

print("=== torrc.d permissions ===")
run("ls -la /etc/tor/torrc.d/")

print("\n=== Fix: chmod 644 on torrc.d conf (debian-tor must read it) ===")
run("chmod 644 /etc/tor/torrc.d/stiq-relay.conf")
run("ls -la /etc/tor/torrc.d/")

# Remove the accidentally-created empty stiq-relay dir (hyphen)
print("\n=== Clean up extra hs dir ===")
run("rmdir /var/lib/tor/stiq-relay 2>/dev/null || true")
run("ls -la /var/lib/tor/ | grep stiq")

print("\n=== torrc.d/stiq-relay.conf content ===")
run("cat /etc/tor/torrc.d/stiq-relay.conf")

print("\n=== Reset Tor failed counter + restart ===")
run("systemctl reset-failed tor@default")
run("systemctl restart tor@default", fatal=False)
time.sleep(5)
run("systemctl status tor@default --no-pager | head -20", fatal=False)

print("\n=== Onion hostname ===")
run("cat /var/lib/tor/stiq_relay/hostname 2>/dev/null || cat /var/lib/tor/stiq-relay/hostname 2>/dev/null || echo 'not yet generated'")

print("\nDone.")
client.close()
