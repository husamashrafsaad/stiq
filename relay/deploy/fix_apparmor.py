# HISTORICAL / BREAK-GLASS ONLY: written for this box's PRE-hardened state (root
# login over password SSH, open firewall). The box is now key-auth-only +
# firewalled, so most of these scripts can no longer connect — kept for reference.
"""Check AppArmor and fix Tor if it's blocking torrc.d reads."""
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

print("=== AppArmor status ===")
run("aa-status 2>&1 | head -20")

print("\n=== Tor AppArmor profile ===")
run("ls /etc/apparmor.d/ | grep tor")
run("grep -n 'torrc.d\\|include' /etc/apparmor.d/system_tor 2>/dev/null || grep -n 'torrc.d\\|include' /etc/apparmor.d/usr.bin.tor 2>/dev/null || echo 'no tor apparmor profile found'")

print("\n=== kern.log AppArmor denials for tor ===")
run("grep -i 'apparmor.*tor\\|tor.*apparmor' /var/log/kern.log 2>/dev/null | tail -10 || echo 'no kern.log entries'")
run("grep -i 'DENIED.*tor' /var/log/syslog 2>/dev/null | tail -10 || echo 'no syslog DENIED entries for tor'")

# If AppArmor is the issue, add the torrc.d path to the local overrides
print("\n=== Add torrc.d to Tor AppArmor local overrides ===")
run("ls /etc/apparmor.d/local/ 2>/dev/null")
run("""cat >> /etc/apparmor.d/local/system_tor << 'AAEOF'
/etc/tor/torrc.d/ r,
/etc/tor/torrc.d/** r,
AAEOF
echo "apparmor local override written" 2>/dev/null; true""")

# Reload AppArmor profile
print("\n=== Reload AppArmor profile ===")
run("apparmor_parser -r /etc/apparmor.d/system_tor 2>&1 || true")

# Also try putting config directly in main torrc instead of drop-in
print("\n=== Alternative: embed config directly in torrc ===")
# Remove the %include line from torrc and put everything inline instead
out, _ = run("grep -n '%include' /etc/tor/torrc")
print("(checking if we should inline instead of drop-in)")

print("\n=== Restart Tor ===")
run("systemctl reset-failed tor@default")
run("systemctl restart tor@default", fatal=False)
time.sleep(5)
run("systemctl status tor@default --no-pager | head -20", fatal=False)
run("journalctl -u tor@default -n 10 --no-pager 2>&1")

print("\nDone.")
client.close()
