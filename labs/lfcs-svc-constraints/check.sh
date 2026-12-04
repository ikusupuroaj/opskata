#!/usr/bin/env bash
# 驗收腳本：只讀取系統狀態，不修改任何東西。輸出格式：PASS|FAIL <步驟 id> <說明>
# 可變數字（後端會在最前面加上）：P_svc P_user P_port P_mem（MB）P_cpu（%）
set -u
pass() { echo "PASS $1 $2"; }
fail() { echo "FAIL $1 $2"; }
S=$P_svc; U=$P_user; PORT=$P_port; MEM=$P_mem; CPU=$P_cpu
prop() { systemctl show -p "$1" --value "$S" 2>/dev/null; }
ans() { tr -d '[:space:]' < "$1" 2>/dev/null; }

f=/opt/answers/svc-user.txt
if [[ ! -f "$f" ]]; then fail user "找不到 $f"
elif [[ "$(ans "$f")" == "$U" ]]; then pass user "答案正確：$S 以 $U 執行"
else fail user "$f 的內容是「$(ans "$f")」，不是 $S 的執行帳號"; fi

f=/opt/answers/svc-port.txt
if [[ ! -f "$f" ]]; then fail port "找不到 $f"
elif [[ "$(ans "$f")" == "$PORT" ]]; then pass port "答案正確：$S 監聽 TCP $PORT"
else fail port "$f 的內容是「$(ans "$f")」，不是 $S 監聽的埠"; fi

# 限制要真的作用在執行中的服務上：服務要在跑，且 systemd 顯示的值正確
if ! systemctl is-active -q "$S"; then
  fail memory "$S 沒有在執行（重開機後）"; fail cpu "$S 沒有在執行（重開機後）"
else
  got=$(prop MemoryMax)
  if [[ "$got" == "$((MEM * 1024 * 1024))" ]]; then pass memory "$S 的 MemoryMax 為 ${MEM}M（重開機後）"
  else fail memory "$S 的 MemoryMax 是「$got」，應為 ${MEM}M（$((MEM * 1024 * 1024))）"; fi
  got=$(prop CPUQuotaPerSecUSec)
  if [[ "$got" == "$((CPU * 10))ms" ]]; then pass cpu "$S 的 CPUQuota 為 ${CPU}%（重開機後）"
  else fail cpu "$S 的 CPUQuotaPerSecUSec 是「$got」，應為 $((CPU * 10))ms（即 ${CPU}%）"; fi
fi
