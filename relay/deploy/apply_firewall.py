# HISTORICAL / BREAK-GLASS ONLY: written for an earlier state of the box's firewall/reboot
# handling. Verify the box's CURRENT nftables ruleset and boot persistence before re-running —
# a stale ruleset here could reopen or misconfigure the firewall rather than fix it.
"""
Apply nftables firewall atomically using nft -f (safe: all rules in one transaction).
Loopback + established rules are in the ruleset BEFORE the drop policy takes effect.
Run AFTER server reboot (which cleared the broken in-memory rules).
"""
import paramiko, sys, io, time

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding="utf-8", errors="replace")

HOST = "43.98.175.213"
KEY  = r"C:\Users\husam\.ssh\id_stiq"

client = paramiko.SSHClient()
client.set_missing_host_key_policy(paramiko.AutoAddPolicy())
client.connect(HOST, username="root", key_filename=KEY, timeout=30)

def run(cmd, fatal=True):
    _, out, err = client.exec_command(cmd)
    rc = out.channel.recv_exit_status()
    o = (out.read() + err.read()).decode("utf-8", errors="replace")
    if o.strip():
        print(o)
    if rc != 0 and fatal:
        print(f"FAILED exit {rc}")
        sys.exit(rc)
    return o, rc

RULESET = """\
flush ruleset

table inet filter {
    chain input {
        type filter hook input priority 0; policy drop;

        iif lo accept
        ct state established,related accept
    }

    chain forward {
        type filter hook forward priority 0; policy drop;
    }

    chain output {
        type filter hook output priority 0; policy accept;
    }
}
"""

print("=== Uploading ruleset ===")
sftp = client.open_sftp()
with sftp.open("/tmp/nftables.rules", "w") as f:
    f.write(RULESET)
sftp.close()

print("=== Applying ruleset atomically ===")
run("nft -f /tmp/nftables.rules")

print("=== Current ruleset ===")
run("nft list ruleset")

print("=== Persisting across reboots ===")
run("nft list ruleset > /etc/nftables.conf")
run("systemctl enable nftables")

print("=== Verifying services ===")
run("systemctl is-active stiq-relay tor@default")
run("ss -tlnp | grep 3334")

print("\nFirewall applied and persisted. All inbound blocked except loopback + established.")
client.close()
