#!/usr/bin/env bash
# 驗收腳本：只讀取系統狀態，不修改任何東西。輸出格式：PASS|FAIL <步驟 id> <說明>
# 可變數字（後端會在最前面加上）：P_ip
set -u
pass() { echo "PASS $1 $2"; }
fail() { echo "FAIL $1 $2"; }
IP=$P_ip; B=/proc/net/bonding/bond0

mode_ok() { grep -q '^Bonding Mode: fault-tolerance (active-backup)' "$B" 2>/dev/null; }
members() { grep '^Slave Interface:' "$B" 2>/dev/null | awk '{print $3}' | sort | tr '\n' ' '; }
ip_ok() { ip -4 -o addr show dev bond0 2>/dev/null | grep -qwF "inet $IP/24"; }

if [[ ! -e "$B" ]]; then fail mode "找不到 bond0"
elif mode_ok; then pass mode "bond0 已建立，模式為 active-backup"
else fail mode "bond0 的模式是「$(grep '^Bonding Mode:' "$B" | cut -d: -f2- | sed 's/^ //')」，應為 active-backup"; fi

m=$(members)
if [[ "$m" == "ens4 ens5 " ]]; then pass members "ens4、ens5 都是 bond0 的成員"
else fail members "bond0 的成員是「${m% }」，應為 ens4 與 ens5"; fi

if ip_ok; then pass ip "bond0 的位址是 $IP/24"
else fail ip "bond0 沒有 $IP/24（目前：$(ip -4 -o addr show dev bond0 2>/dev/null | awk '{print $4}' | tr '\n' ' ')）"; fi

all_ok() { [[ -e "$B" ]] && mode_ok && [[ "$(members)" == "ens4 ens5 " ]] && ip_ok; }
# 重開機後位址可能晚幾秒才出現：bond0 已存在但還沒全對時，最多再等 15 秒
if ! all_ok && [[ -e "$B" ]]; then for _ in $(seq 1 15); do sleep 1; all_ok && break; done; fi
if all_ok; then pass persist "重開機後 bond0 的模式、成員、位址都還在"
else fail persist "重開機後 bond0 的設定不完整（用 ip 指令臨時設定的會消失，要寫進 /etc/netplan）"; fi
