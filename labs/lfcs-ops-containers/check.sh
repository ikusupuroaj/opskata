#!/usr/bin/env bash
# 驗收腳本：只讀取系統狀態，不修改任何東西。輸出格式：PASS|FAIL <步驟 id> <說明>
# 可變數字（後端會在最前面加上）：P_name P_port P_webdir P_token（P_engine 只給標準解答用；學員用哪套引擎都可以）
set -u
pass() { echo "PASS $1 $2"; }
fail() { echo "FAIL $1 $2"; }
N=$P_name; PORT=$P_port; DIR=$P_webdir; TOKEN=$P_token
HTML=/usr/share/nginx/html

# 找出哪套引擎有這個容器（兩套都有時取正在跑的那個）。inspect 的 JSON 用 python 解析。
ENG=""; RUN=""; IMG=""; MNT=""; POL=""
for e in docker podman; do
  command -v "$e" >/dev/null 2>&1 || continue
  j=$("$e" inspect --type container "$N" 2>/dev/null) || continue
  info=$(printf '%s' "$j" | python3 -c '
import json, sys
d = json.load(sys.stdin)[0]
st = d.get("State") or {}
cfg = d.get("Config") or {}
hc = d.get("HostConfig") or {}
mounts = ",".join("%s=%s" % (m.get("Source", ""), m.get("Destination", "")) for m in (d.get("Mounts") or []))
print("\t".join([str(bool(st.get("Running"))).lower(), cfg.get("Image") or d.get("ImageName") or "", mounts, (hc.get("RestartPolicy") or {}).get("Name") or ""]))
' 2>/dev/null) || continue
  IFS=$'\t' read -r r i m p <<<"$info"
  if [[ -z "$ENG" || "$r" == "true" ]]; then ENG=$e; RUN=$r; IMG=$i; MNT=$m; POL=$p; fi
done

if [[ -z "$ENG" ]]; then fail s1 "docker 和 podman 都找不到名為 $N 的容器（用 sudo docker ps -a 或 sudo podman ps -a 檢查）"
elif [[ "$IMG" != *nginx* ]]; then fail s1 "容器 $N（$ENG）用的映像是 $IMG，不是 nginx"
elif [[ "$RUN" != "true" ]]; then fail s1 "容器 $N（$ENG）存在但沒有在跑"
else pass s1 "容器 $N 用 $ENG 跑著 nginx"; fi

want="$(readlink -f "$DIR" 2>/dev/null || echo "$DIR")=$HTML"
if [[ -z "$ENG" ]]; then fail s2 "還沒有容器 $N"
elif [[ ",$MNT," == *",$want,"* || ",$MNT," == *",$DIR=$HTML,"* ]]; then pass s2 "$DIR 已掛到容器的 $HTML"
else fail s2 "容器 $N 沒有把 $DIR 掛到 $HTML（目前的掛載：${MNT:-沒有}）"; fi

body=$(curl -s --max-time 5 "http://127.0.0.1:$PORT/" 2>/dev/null)
if [[ "$body" == *"$TOKEN"* ]]; then pass s3 "http://localhost:$PORT/ 看得到 $DIR/index.html 的內容"
elif [[ -n "$body" ]]; then fail s3 "連得到 $PORT 埠，但內容不是 $DIR/index.html（檢查掛載）"
else fail s3 "連不到 http://localhost:$PORT/（檢查 -p $PORT:80 與容器是否在跑）"; fi

# 這一步取重開機後的結果
if [[ "$RUN" == "true" && "$body" == *"$TOKEN"* ]]; then pass s4 "容器 $N 在跑、網站連得到（重開機後）"
elif [[ "$ENG" == "podman" && "$POL" == "always" ]] && ! systemctl is-enabled -q podman-restart.service 2>/dev/null; then
  fail s4 "重啟政策是 always，但 podman-restart.service 沒有啟用，重開機後容器不會自己起來"
elif [[ -n "$ENG" && "$POL" != "always" && "$POL" != "unless-stopped" ]]; then fail s4 "容器 $N 的重啟政策是「${POL:-no}」，重開機後不會自己起來"
else fail s4 "容器 $N 沒有在跑或網站連不到（重開機後）"; fi
