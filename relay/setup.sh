#!/bin/bash
# Pangmote's relay on a fresh Ubuntu 24.04 server: run as root from this folder, after the domain's
# A record points at the server (Caddy fetches the certificate at once):
#   scp -r relay root@<server>:/root/ && ssh root@<server> 'bash /root/relay/setup.sh'
# Run again, it puts the files of this folder in place and restarts what changed.
set -euo pipefail
cd "$(dirname "$0")"
export DEBIAN_FRONTEND=noninteractive
APT="apt-get -y -o DPkg::Lock::Timeout=600"

# 1 GB of swap (a 512 MB droplet).
if ! swapon --show | grep -q /swapfile; then
  fallocate -l 1G /swapfile
  chmod 600 /swapfile
  mkswap /swapfile >/dev/null
  swapon /swapfile
  grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi
echo 'vm.swappiness=10' > /etc/sysctl.d/90-pangmote-swap.conf
sysctl -q -p /etc/sysctl.d/90-pangmote-swap.conf

# ntfy and Caddy from their own apt repositories.
if ! command -v ntfy >/dev/null || ! command -v caddy >/dev/null; then
  $APT update -q
  $APT install -q curl gnupg ca-certificates apt-transport-https debian-keyring debian-archive-keyring
  mkdir -p /etc/apt/keyrings
  curl -fsSL -o /etc/apt/keyrings/ntfy.gpg https://archive.ntfy.sh/apt/keyring.gpg
  echo "deb [arch=amd64 signed-by=/etc/apt/keyrings/ntfy.gpg] https://archive.ntfy.sh/apt stable main" > /etc/apt/sources.list.d/ntfy.list
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --batch --yes --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
  chmod o+r /usr/share/keyrings/caddy-stable-archive-keyring.gpg /etc/apt/sources.list.d/caddy-stable.list
  $APT update -q
  $APT install -q ntfy caddy
fi

# Both started again after any end nobody asked for.
for s in ntfy caddy; do
  install -d /etc/systemd/system/$s.service.d
  install -m 644 restart.conf /etc/systemd/system/$s.service.d/90-pangmote.conf
done
systemctl daemon-reload

# ntfy
[ -f /etc/ntfy/server.yml.dist ] || cp /etc/ntfy/server.yml /etc/ntfy/server.yml.dist
install -m 644 server.yml /etc/ntfy/server.yml
install -d -o ntfy -g ntfy -m 700 /var/cache/ntfy /var/cache/ntfy/attachments
systemctl enable ntfy >/dev/null 2>&1
systemctl restart ntfy

# The inquiries: a program of its own (inquiry.py). The owner puts its token in with inquiry-token.sh.
install -d -m 755 /usr/local/lib/pangmote
install -m 644 inquiry.py /usr/local/lib/pangmote/inquiry.py
install -m 755 inquiry-token.sh /usr/local/lib/pangmote/inquiry-token.sh
install -d -m 700 /etc/pangmote-inquiry
[ -e /etc/pangmote-inquiry/token ] || install -m 600 /dev/null /etc/pangmote-inquiry/token
install -m 644 inquiry.service /etc/systemd/system/pangmote-inquiry.service
systemctl daemon-reload
systemctl enable pangmote-inquiry >/dev/null 2>&1
systemctl restart pangmote-inquiry

# Caddy
[ -f /etc/caddy/Caddyfile.dist ] || cp /etc/caddy/Caddyfile /etc/caddy/Caddyfile.dist
install -m 644 Caddyfile /etc/caddy/Caddyfile
caddy validate --adapter caddyfile --config /etc/caddy/Caddyfile 2>&1 | tail -1
systemctl reload caddy || systemctl restart caddy

# The system log: a week.
install -d /etc/systemd/journald.conf.d
install -m 644 journald.conf /etc/systemd/journald.conf.d/90-pangmote.conf
systemctl restart systemd-journald

# Firewall on the machine too (the provider's cloud firewall is the first one): ssh, http, https.
ufw allow 22/tcp >/dev/null
ufw allow 80/tcp >/dev/null
ufw allow 443/tcp >/dev/null
ufw --force enable >/dev/null

# ssh: keys only, also for root.
echo 'PermitRootLogin prohibit-password' > /etc/ssh/sshd_config.d/10-pangmote.conf
sshd -t
systemctl reload ssh

# Security updates install by themselves (Ubuntu's default); reboot for them at 04:30 KST when needed.
cat > /etc/apt/apt.conf.d/52pangmote-reboot <<'EOF'
Unattended-Upgrade::Automatic-Reboot "true";
Unattended-Upgrade::Automatic-Reboot-Time "19:30";
EOF

sleep 2
systemctl is-active ntfy caddy pangmote-inquiry
