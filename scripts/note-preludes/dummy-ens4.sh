# 學習筆記實機檢查的準備指令（給 run-note.js --prelude 用，以 root 在測試機執行）。
# 練習機的第二張網卡 ens4：測試機沒有，用 systemd-networkd 建一張同名的假網卡（重開機後還在）
cat > /etc/systemd/network/10-ens4.netdev <<'X'
[NetDev]
Name=ens4
Kind=dummy
X
networkctl reload
for _ in $(seq 1 10); do ip link show ens4 >/dev/null 2>&1 && break; sleep 1; done
ip -br link show ens4
