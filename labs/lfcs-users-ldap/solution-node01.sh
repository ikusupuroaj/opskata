#!/usr/bin/env bash
# 標準解答（在 node01 以 root 執行）：自動測試用。可變數字由後端加在最前面：P_user P_uid P_group
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq sssd-ldap libnss-sss libpam-sss ldap-utils >/dev/null
cat > /etc/sssd/sssd.conf <<CONF
[sssd]
services = nss, pam
domains = lab

[domain/lab]
id_provider = ldap
auth_provider = ldap
ldap_uri = ldap://node02
ldap_search_base = dc=lab,dc=example
ldap_auth_disable_tls_never_use_in_production = true
CONF
chmod 600 /etc/sssd/sssd.conf
systemctl enable sssd
systemctl restart sssd
pam-auth-update --enable mkhomedir
for _ in $(seq 1 15); do getent passwd "$P_user" >/dev/null && break; sleep 1; done
su - "$P_user" -c true
