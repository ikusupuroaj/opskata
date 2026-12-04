#!/usr/bin/env bash
# 標準解答：自動測試用（scripts/selftest-lab.js 會先驗收一次確認全錯，執行本檔後再驗收確認全對）。
# 以 root 執行；可變數字由後端加在最前面：P_vm P_pw
# 走學員要走的路：重開 → 開機選單 → 加 rw init=/bin/bash → 改密碼 → exec /sbin/init 回到正常開機。
# 為了讓自動操作穩定，改用選單的命令列（按 c）逐行輸入開機指令；指令內容先關機離線讀 grub.cfg 取得。
set -euo pipefail
VM=$P_vm; PW=$P_pw; D=/var/lib/libvirt/images/$VM.qcow2
virsh destroy "$VM" >/dev/null 2>&1 || true
modprobe nbd max_part=8
N=/dev/nbd1; M=$(mktemp -d); W=$(mktemp -d)
qemu-nbd -r -c "$N" "$D"
cleanup() { umount "$M" 2>/dev/null || true; qemu-nbd -d "$N" >/dev/null 2>&1 || true; rm -rf "$M" "$W"; }
trap cleanup EXIT
for i in $(seq 1 40); do b=$(lsblk -nrpo NAME,LABEL "$N" | awk '$2=="BOOT"{print $1}'); [[ -n "$b" ]] && break; sleep 0.5; done
mount -o ro,noload "$b" "$M"
awk -v w="$W" '/^menuentry /{f=1;next} f&&/^}/{exit}
  f&&$1=="search"&&!s{sub(/^[ \t]+/,"");s=$0} f&&$1=="linux"{sub(/^[ \t]+/,"");l=$0} f&&$1=="initrd"{sub(/^[ \t]+/,"");i=$0}
  END{gsub(/\t/," ",s);gsub(/\t/," ",l);gsub(/\t/," ",i);print s > (w "/search"); print l > (w "/linux"); print i > (w "/initrd")}' "$M/grub/grub.cfg"
umount "$M"; qemu-nbd -d "$N" >/dev/null
cat > "$W/rescue.exp" <<'XEOF'
set vm [lindex $argv 0]; set pw [lindex $argv 1]; set w [lindex $argv 2]
proc rd {w n} { set f [open $w/$n]; set v [string trim [read $f]]; close $f; return $v }
log_user 0
set timeout 120
spawn virsh start $vm --console
expect {
  "GNU GRUB" {}
  timeout { puts "沒看到開機選單"; exit 2 }
}
sleep 2
send "c"
expect {
  "grub>" {}
  timeout { puts "進不了選單命令列"; exit 3 }
}
if {[rd $w search] ne ""} { send "[rd $w search]\r"; expect "grub>" }
send "[rd $w linux] rw init=/bin/bash\r"; expect "grub>"
send "[rd $w initrd]\r"; expect "grub>"
send "boot\r"
set timeout 10
set ok 0
for {set i 0} {$i < 30 && !$ok} {incr i} {
  send "echo SH_\$((6*7))\r"
  expect {
    "SH_42" { set ok 1 }
    timeout {}
  }
}
if {!$ok} { puts "沒進到救援 shell"; exit 4 }
set timeout 60
send "mount -o remount,rw / ; echo 'root:$pw' | chpasswd && sync && echo OK_\$((40+2))\r"
expect {
  "OK_42" {}
  timeout { puts "改密碼失敗"; exit 5 }
}
set timeout 180
send "exec /sbin/init\r"
expect {
  "login:" {}
  timeout { puts "回到正常開機後沒看到 login:"; exit 6 }
}
XEOF
expect "$W/rescue.exp" "$VM" "$PW" "$W"
