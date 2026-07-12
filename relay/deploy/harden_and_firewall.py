# HISTORICAL / BREAK-GLASS ONLY: this is the ONE-TIME script that performed the box's
# password→key-auth hardening. The box has already been hardened (key-auth + firewalled),
# so re-running the password-based connect step below will simply fail — kept for reference.
"""
1. Install SSH public key (key-only auth from now on)
2. Harden sshd_config (PermitRootLogin prohibit-password, no password auth)
3. Apply nftables firewall (drop all inbound except loopback+established)
"""
import paramiko, sys, io, time

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding="utf-8", errors="replace")

HOST     = "43.98.175.213"
PASSWORD = sys.argv[1]
PUBKEY   = sys.argv[2]   # contents of id_stiq.pub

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

# ── 1. Install authorized key ───────────────────────────────────────────────
print("=== Installing SSH public key ===")
run("mkdir -p /root/.ssh && chmod 700 /root/.ssh")
# Append only if not already present
run(f"grep -qxF '{PUBKEY}' /root/.ssh/authorized_keys 2>/dev/null || echo '{PUBKEY}' >> /root/.ssh/authorized_keys")
run("chmod 600 /root/.ssh/authorized_keys")
run("cat /root/.ssh/authorized_keys")

# ── 2. Harden sshd ─────────────────────────────────────────────────────────
print("\n=== Hardening sshd_config ===")
# Backup
run("cp /etc/ssh/sshd_config /etc/ssh/sshd_config.bak")
# Set PermitRootLogin prohibit-password (key only, no password)
run(r"sed -i 's/^#\?PermitRootLogin.*/PermitRootLogin prohibit-password/' /etc/ssh/sshd_config")
# Disable password authentication
run(r"sed -i 's/^#\?PasswordAuthentication.*/PasswordAuthentication no/' /etc/ssh/sshd_config")
# Ensure PubkeyAuthentication is on
run(r"sed -i 's/^#\?PubkeyAuthentication.*/PubkeyAuthentication yes/' /etc/ssh/sshd_config")
run("grep -E 'PermitRootLogin|PasswordAuthentication|PubkeyAuthentication' /etc/ssh/sshd_config")
# Validate config before reloading
run("sshd -t")
run("systemctl reload sshd")
print("sshd hardened OK")

# ── 3. Apply firewall ───────────────────────────────────────────────────────
print("\n=== Applying nftables firewall ===")
# NOTE: this drops all new inbound TCP:22 connections.
# Future SSH: torsocks ssh root@<onion> or Alibaba console.
run("nft flush ruleset")
run("nft add table inet filter")
run("nft add chain inet filter input   '{ type filter hook input priority 0; policy drop; }'")
run("nft add chain inet filter forward '{ type filter hook forward priority 0; policy drop; }'")
run("nft add chain inet filter output  '{ type filter hook output priority 0; policy accept; }'")
run("nft add rule inet filter input iif lo accept")
run("nft add rule inet filter input ct state established,related accept")
print("Firewall applied. Inbound dropped (loopback + established allowed).")

# Persist ruleset across reboots
run("nft list ruleset > /etc/nftables.conf")
run("systemctl enable nftables 2>/dev/null || true")
run("nft list ruleset")

print("\nDone. SSH now key-only. Firewall live.")
client.close()
