# HISTORICAL / BREAK-GLASS ONLY: written for this box's PRE-hardened state (root
# login over password SSH, open firewall). The box is now key-auth-only +
# firewalled, so most of these scripts can no longer connect — kept for reference.
"""One-shot deploy: SCP relay binary + setup script + public key, then run setup."""
import paramiko
import os
import sys

HOST = "43.98.175.213"
USER = "root"
PASSWORD = sys.argv[1]

RELAY_DIR = os.path.dirname(os.path.abspath(__file__))
RELAY_ROOT = os.path.dirname(RELAY_DIR)

FILES = [
    (os.path.join(RELAY_ROOT, "stiq-relay-linux"), "/tmp/stiq-relay-bin"),
    (os.path.join(RELAY_DIR, "server-setup.sh"),   "/tmp/server-setup.sh"),
    (os.path.join(RELAY_ROOT, "issuer_public.pem"), "/tmp/issuer_public.pem"),
    (os.path.join(RELAY_DIR, "stiq-relay.service"), "/tmp/stiq-relay.service"),
]

print(f"Connecting to {HOST}...")
client = paramiko.SSHClient()
client.set_missing_host_key_policy(paramiko.AutoAddPolicy())
client.connect(HOST, username=USER, password=PASSWORD, timeout=30)
print("Connected.")

# Clean up any stale files from previous attempts
_, stdout, _ = client.exec_command("rm -f /tmp/stiq-relay-bin /tmp/server-setup.sh /tmp/issuer_public.pem /tmp/stiq-relay.service")
stdout.channel.recv_exit_status()

sftp = client.open_sftp()
for local, remote in FILES:
    size = os.path.getsize(local)
    print(f"Uploading {os.path.basename(local)} ({size//1024//1024} MB)...")
    sftp.put(local, remote)
    print(f"  -> {remote} OK")
sftp.close()

def run(cmd, desc=""):
    print(f"  $ {cmd}" if desc == "" else f"  [{desc}]")
    _, out, err = client.exec_command(cmd)
    rc = out.channel.recv_exit_status()
    o = out.read().decode()
    e = err.read().decode()
    if o: print(o, end="")
    if e: print(e, end="")
    if rc != 0:
        print(f"  FAILED (exit {rc})")
        sys.exit(rc)
    return o

run("cp /tmp/stiq-relay-bin /root/stiq-relay-bin && chmod +x /root/stiq-relay-bin", "copy binary")
run("cp /tmp/issuer_public.pem /root/issuer_public.pem", "copy pubkey")
# Patch RELAY_BIN in setup.sh to point at stiq-relay-bin (avoids clash with existing stiq-relay/ dir)
run("sed -i 's|RELAY_BIN=.*|RELAY_BIN=\"${HOME}/stiq-relay-bin\"|' /tmp/server-setup.sh", "patch setup.sh")
run("ls -la /root/stiq-relay-bin /root/issuer_public.pem", "verify files")

print("\nRunning server-setup.sh...")
_, stdout, stderr = client.exec_command(
    "chmod +x /tmp/server-setup.sh && bash /tmp/server-setup.sh 2>&1",
    get_pty=True,
    timeout=120,
)
for line in stdout:
    print(line.encode("ascii", "replace").decode("ascii"), end="")

exit_code = stdout.channel.recv_exit_status()
client.close()

if exit_code != 0:
    print(f"\nsetup.sh exited with code {exit_code}")
    sys.exit(exit_code)
print("\nDeployment complete.")
