#!/usr/bin/env bash
# 驗收腳本（在 node01 執行）：只讀取狀態，不修改任何東西。輸出格式：PASS|FAIL <步驟 id> <說明>
# 可變數字（後端會在最前面加上）：P_n P_y
set -u
pass() { echo "PASS $1 $2"; }
fail() { echo "FAIL $1 $2"; }
GW="192.168.$P_n.12"; NET="172.$P_y.0.0/24"; DST="172.$P_y.0.1"

route_ok() { local r; r=$(ip -4 route get "$DST" 2>/dev/null | head -1); [[ "$r" == *" via $GW dev ens4"* ]]; }
reach_ok() { local i; for i in 1 2 3; do ping -c 1 -W 2 "$DST" >/dev/null 2>&1 && return 0; done; return 1; }
def_ok() { ip -4 route show default 2>/dev/null | grep -q 'dev eth0'; }
# 重開機後網路可能晚幾秒才設定好：路由還沒對時最多再等 15 秒
if ! route_ok; then for _ in $(seq 1 15); do route_ok && break; sleep 1; done; fi

if route_ok; then pass route "往 $DST 的封包經 $GW 從 ens4 出去"
else fail route "往 $DST 走的是「$(ip -4 route get "$DST" 2>/dev/null | head -1 | sed 's/ uid.*//')」，應經 $GW dev ens4"; fi

if ! def_ok; then fail reach "預設路由不是走 eth0 了（不要改預設路由）"
elif ! route_ok; then fail reach "往 $DST 的路由不對（要經 $GW 走 ens4）"
elif reach_ok; then pass reach "ping 得到 $DST，預設路由仍走 eth0"
else fail reach "ping 不到 $DST"; fi

if route_ok && reach_ok && def_ok; then pass persist "重開機後路由仍在，連得到 $DST"
else fail persist "重開機後沒有往 $NET 的路由或連不到（ip route add 只在當下有效，要寫進 netplan）"; fi
