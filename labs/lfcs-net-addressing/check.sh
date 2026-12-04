#!/usr/bin/env bash
# 驗收腳本：只讀取系統狀態，不修改任何東西。輸出格式：PASS|FAIL <步驟 id> <說明>
# 可變數字（後端會在最前面加上）：P_net P_dns P_domain P_host
set -u
pass() { echo "PASS $1 $2"; }
fail() { echo "FAIL $1 $2"; }
IF=ens4; IP4="192.168.$P_net.11/24"; IP6="fd00:$P_net::11/64"; PEER="192.168.$P_net.20"

v4() { ip -4 -o addr show dev $IF 2>/dev/null | awk '{print $4}'; }
v6() { ip -6 -o addr show dev $IF scope global 2>/dev/null | awk '{print $4}'; }
dnss() { resolvectl dns $IF 2>/dev/null | cut -d: -f2- | tr ' ' '\n' | sed '/^$/d'; }
doms() { resolvectl domain $IF 2>/dev/null | cut -d: -f2- | tr ' ' '\n' | sed '/^$/d'; }
ok_all() { v4 | grep -qxF "$IP4" && v6 | grep -qxF "$IP6" && dnss | grep -qxF "$P_dns" && doms | grep -qxF "$P_domain"; }
# 重開機後位址與 DNS 可能晚幾秒才出現：網卡已有任何設定時最多再等 15 秒
if ! ok_all && [[ -n "$(v4)$(v6)" ]]; then for _ in $(seq 1 15); do sleep 1; ok_all && break; done; fi

if v4 | grep -qxF "$IP4"; then pass ipv4 "$IF 的 IPv4 是 $IP4"
else fail ipv4 "$IF 沒有 $IP4（目前：$(v4 | tr '\n' ' ')）"; fi

if v6 | grep -qxF "$IP6"; then pass ipv6 "$IF 的 IPv6 有 $IP6"
else fail ipv6 "$IF 沒有 $IP6（目前：$(v6 | tr '\n' ' ')）"; fi

if ! dnss | grep -qxF "$P_dns"; then fail dns "$IF 的 DNS 伺服器沒有 $P_dns（目前：$(dnss | tr '\n' ' ')）"
elif ! doms | grep -qxF "$P_domain"; then fail dns "$IF 的搜尋網域沒有 $P_domain（目前：$(doms | tr '\n' ' ')）"
else pass dns "$IF 的 DNS 伺服器是 $P_dns，搜尋網域 $P_domain"; fi

short=$(timeout 5 getent ahostsv4 "$P_host" 2>/dev/null | awk 'NR==1 {print $1}')
full=$(timeout 5 getent ahostsv4 "$P_host.$P_domain" 2>/dev/null | awk 'NR==1 {print $1}')
if [[ "$short" != "$PEER" ]]; then fail hosts "$P_host 解析成「${short:-查不到}」，應為 $PEER"
elif [[ "$full" != "$PEER" ]]; then fail hosts "$P_host.$P_domain 解析成「${full:-查不到}」，應為 $PEER"
else pass hosts "$P_host 與 $P_host.$P_domain 都解析成 $PEER"; fi

# 不能在 ens4 設預設閘道：只提示，不另設步驟（設了會讓 eth0 的連線出問題，驗收本身多半也跑不起來）
