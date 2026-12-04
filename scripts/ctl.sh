#!/usr/bin/env bash
# 開發用：直接從原始碼資料夾啟動／停止 opskata 後端（用 PID 檔管理，避免 pkill -f 誤殺自己）
# 用安裝程式裝好的主機請改用 sudo opskata／systemctl。
# 用法：scripts/ctl.sh start|stop|restart|status   （環境變數 LAB_* 會傳給後端）
set -u
cd "$(dirname "$0")/.."
PIDFILE=state/server.pid
mkdir -p state
is_running() { [[ -f $PIDFILE ]] && kill -0 "$(cat $PIDFILE)" 2>/dev/null; }
case "${1:-status}" in
  start)
    if systemctl is-enabled --quiet opskata 2>/dev/null; then
      echo "這台已用安裝程式裝成背景服務，請改用：sudo systemctl start|stop|restart opskata（或 sudo opskata status）"; exit 1
    fi
    if is_running; then echo "已在執行（PID $(cat $PIDFILE)）"; exit 0; fi
    # 保留上一次的紀錄（查當機原因用）。不叫 server.log.1：那是 logrotate 分割出來的檔名
    [[ -f state/server.log ]] && mv -f state/server.log state/server.log.prev
    # 用 >>（附加模式）：logrotate 的 copytruncate 清空檔案後，後端才會從頭接著寫，不會留下空洞
    nohup node server/server.js >> state/server.log 2>&1 &
    echo $! > $PIDFILE; sleep 1
    if is_running; then head -2 state/server.log; else echo "啟動失敗："; cat state/server.log; exit 1; fi ;;
  stop)
    if is_running; then
      kill "$(cat $PIDFILE)"
      for _ in $(seq 1 30); do is_running || break; sleep 0.5; done   # 等舊程序真的結束（最多 15 秒），避免 restart 時連接埠還被佔著
      if is_running; then echo "15 秒內沒有結束，請檢查 PID $(cat $PIDFILE)"; exit 1; fi
      rm -f $PIDFILE; echo "已停止"
    else echo "沒有在執行"; fi ;;
  restart) "$0" stop; "$0" start ;;
  status)
    if systemctl is-enabled --quiet opskata 2>/dev/null; then echo "這台已裝成背景服務，請改用：sudo opskata status"; exit 0; fi
    if is_running; then echo "執行中（PID $(cat $PIDFILE)）"; else echo "沒有在執行"; fi ;;
esac
