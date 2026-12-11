# 學習筆記實機檢查的準備指令（給 run-note.js --prelude 用，以 root 在測試機執行）。
# 練習機（labs/lfcs-net-bonding）的兩張額外網卡 ens4、ens5：測試機沒有，用 systemd-networkd 建兩張同名的假網卡（重開機後還在）
for n in ens4 ens5; do
cat > /etc/systemd/network/10-$n.netdev <<X
[NetDev]
Name=$n
Kind=dummy
X
done
networkctl reload
for _ in $(seq 1 10); do ip link show ens4 >/dev/null 2>&1 && ip link show ens5 >/dev/null 2>&1 && break; sleep 1; done
ip -br link show ens4
ip -br link show ens5
