# 學習筆記實機檢查的準備指令（給 run-note.js --prelude 用，以 root 在測試機執行）。
# 本站練習機（labs/lfcs-net-troubleshoot）在 cloud-init 的 user-data 設了 manage_etc_hosts: false，
# 學員改的 /etc/hosts 重開機後才不會被蓋掉。Multipass 開的測試機沒有；實測在 /etc/cloud/cloud.cfg.d/ 加
# manage_etc_hosts: false 沒有用（Multipass 的 vendor-data 設成 true，合併後仍是 true），
# 所以改成把 cloud-init 的 update_etc_hosts 模組從 /etc/cloud/cloud.cfg 的清單拿掉（實測重開機後 /etc/hosts 不再被重寫）
sed -i '/^ *- update_etc_hosts$/d' /etc/cloud/cloud.cfg
