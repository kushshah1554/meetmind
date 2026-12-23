#!/bin/sh
# Run ONCE as root on a fresh Ubuntu VM: sh server-setup.sh "<your ssh public key>"
# Creates a non-root user, a firewall, 4 GB swap and Docker. Safe to re-run.
set -eu
[ "$(id -u)" = 0 ] || { echo "run as root" >&2; exit 1; }
key="${1:?pass the SSH public key to authorise}"

id meetmind >/dev/null 2>&1 || adduser --disabled-password --gecos "" meetmind
install -d -m 700 -o meetmind -g meetmind /home/meetmind/.ssh
grep -qxF "$key" /home/meetmind/.ssh/authorized_keys 2>/dev/null || echo "$key" >> /home/meetmind/.ssh/authorized_keys
chown meetmind:meetmind /home/meetmind/.ssh/authorized_keys
chmod 600 /home/meetmind/.ssh/authorized_keys

# Keys only, and no root login over SSH.
printf 'PermitRootLogin no\nPasswordAuthentication no\n' > /etc/ssh/sshd_config.d/10-meetmind.conf
systemctl reload ssh

if [ ! -f /swapfile ]; then
  fallocate -l 4G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
  echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

apt-get update
apt-get install -y ca-certificates curl ufw
command -v docker >/dev/null || curl -fsSL https://get.docker.com | sh
usermod -aG docker meetmind

ufw default deny incoming
ufw allow 22/tcp
ufw allow 80/tcp
ufw allow 443/tcp
ufw --force enable
echo "done. Also open ports 80 and 443 in the cloud network's security list."
