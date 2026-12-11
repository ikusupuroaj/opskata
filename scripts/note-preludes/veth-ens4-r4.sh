# 學習筆記實機檢查的準備指令（給 run-note.js --prelude 用，以 root 在測試機執行）。
# 練習機的第二張網卡 ens4 另一頭接著路由器 node02。測試機只有一台，所以用 systemd-networkd 建一對虛擬網路線（veth）：
# 一頭叫 ens4（和練習機同名），另一頭叫 r4（之後在筆記裡把它放進 network namespace 當路由器）。重開機後兩頭都還在，
# r4 設成開機自動啟動（ActivationPolicy=always-up），這樣 ens4 才會有連線訊號（carrier），netplan 的路由才會裝上去
cat > /etc/systemd/network/10-ens4.netdev <<'X'
[NetDev]
Name=ens4
Kind=veth

[Peer]
Name=r4
X
cat > /etc/systemd/network/10-r4.network <<'X'
[Match]
Name=r4

[Link]
ActivationPolicy=always-up
X
networkctl reload
for _ in $(seq 1 10); do ip link show ens4 >/dev/null 2>&1 && ip link show r4 >/dev/null 2>&1 && break; sleep 1; done
ip -br link show ens4
ip -br link show r4
