#!/usr/bin/env bash
# 驗收腳本：只讀取系統狀態，不修改任何東西。輸出格式：PASS|FAIL <步驟 id> <說明>
# 可變數字（後端會在最前面加上）：P_swappiness P_conf P_dirty
set -u
pass() { echo "PASS $1 $2"; }
fail() { echo "FAIL $1 $2"; }
SW=$P_swappiness; F=/etc/sysctl.d/$P_conf; DR=$P_dirty
val() { sysctl -n "$1" 2>/dev/null; }
# 設定檔裡是否有「參數 = 值」（參數可寫成點或斜線）
in_file() { local k=${2//./[./]}; grep -Eq "^[[:space:]]*${k}[[:space:]]*=[[:space:]]*$3[[:space:]]*(#.*)?$" "$1" 2>/dev/null; }

got=$(val net.ipv4.ip_forward)
if [[ "$got" == "1" ]]; then pass forward "net.ipv4.ip_forward = 1"
else fail forward "net.ipv4.ip_forward 目前是 $got，應為 1（重開機後要仍有效）"; fi

got=$(val vm.swappiness)
if [[ "$got" == "$SW" ]]; then pass swappiness "vm.swappiness = $SW"
else fail swappiness "vm.swappiness 目前是 $got，應為 $SW（重開機後要仍有效）"; fi

if [[ ! -f "$F" ]]; then fail file "找不到 $F"
elif ! in_file "$F" net.ipv4.ip_forward 1; then fail file "$F 裡沒有 net.ipv4.ip_forward = 1"
elif ! in_file "$F" vm.swappiness "$SW"; then fail file "$F 裡沒有 vm.swappiness = $SW"
else pass file "$F 有兩個持久設定"; fi

got=$(val vm.dirty_ratio)
persisted=$(grep -lsE '^[[:space:]]*vm[./]dirty_ratio[[:space:]]*=' /etc/sysctl.conf /etc/sysctl.d/*.conf /run/sysctl.d/*.conf | head -1)
if [[ -n "$persisted" ]]; then fail runtime "vm.dirty_ratio 被寫進 $persisted 了，這個值只能暫時修改"
elif [[ "$got" == "$DR" ]]; then pass runtime "vm.dirty_ratio 目前是 $DR，且沒有寫進設定檔"
else fail runtime "vm.dirty_ratio 目前是 $got，應為 $DR"; fi
