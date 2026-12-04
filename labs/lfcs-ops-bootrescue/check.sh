#!/usr/bin/env bash
# 驗收腳本：只讀取系統狀態，不修改任何東西（只透過序列主控台登入一次再登出）。輸出格式：PASS|FAIL <步驟 id> <說明>
# 可變數字（後端會在最前面加上）：P_vm P_pw
set -u
pass() { echo "PASS $1 $2"; }
fail() { echo "FAIL $1 $2"; }
VM=$P_vm; PW=$P_pw

st=$(virsh domstate "$VM" 2>/dev/null)
if [[ "$st" != running ]]; then
  fail password "$VM 目前是「${st:-找不到}」，要開著才能用新密碼登入檢查"
  fail boot "$VM 沒有在跑（sudo virsh start $VM）"
  exit 0
fi

# 接上序列主控台：按幾次 Enter 找 login: 提示；若有人已登入（# 或 $ 提示字元）先登出；
# 若還在救援 shell（init=/bin/bash 顯示 (none)，init=/bin/sh 只有 #）就不動它，直接回報。
exp=$(mktemp); trap 'rm -f "$exp"' EXIT
cat > "$exp" <<'XEOF'
set vm [lindex $argv 0]
set pw [lindex $argv 1]
log_user 0
set timeout 5
proc out {s} { puts $s; exit 0 }
spawn virsh console $vm --force
sleep 1
# 先不按鍵、看 2 秒：停在開機選單（倒數每秒會重畫）就不送 Enter，免得用預設項目開機
expect {
  "GNU GRUB" { out IN_GRUB }
  "highlighted entry" { out IN_GRUB }
  "grub>" { out IN_GRUB }
  timeout {}
}
# 已登入的一般 shell：提示字元是 <使用者>@<vm 名稱>:…，才幫忙登出；其他 # 或 $（例如 init=/bin/sh）一律當救援 shell，不送 exit（它是第一個程式，結束會讓核心當掉）
set re "@"; append re $vm {:[^\r\n]*[#$] $}
set found 0
for {set i 0} {$i < 5 && !$found} {incr i} {
  send "\r"
  expect {
    "(none)" { out STUCK_RESCUE }
    "login:" { set found 1 }
    -re $re { send "exit\r" }
    -re {[#$] $} { out STUCK_RESCUE }
    "grub>" { out IN_GRUB }
    timeout {}
  }
}
if {!$found} { out NO_PROMPT }
send "root\r"
expect {
  "assword:" {}
  timeout { out NO_PROMPT }
}
send "$pw\r"
set timeout 15
expect {
  "incorrect" { out LOGIN_BAD }
  -re {root@[^:]*:[^\r\n]*# } { send "exit\r"; sleep 1; out LOGIN_OK }
  timeout { out NO_PROMPT }
}
XEOF
r=$(timeout 50 expect "$exp" "$VM" "$PW" 2>/dev/null)
case "$r" in
  LOGIN_OK)     pass password "用 root／$PW 從主控台登入成功"
                pass boot "$VM 救援後已回到正常開機，可用新密碼登入" ;;
  LOGIN_BAD)    fail password "用 root／$PW 登入被拒，密碼還不對"
                fail boot "$VM 有開到登入畫面，但還不能用新密碼登入（先完成上一步）" ;;
  STUCK_RESCUE) fail password "$VM 還停在救援 shell，回到正常開機後才能用新密碼登入檢查"
                fail boot "$VM 還停在救援 shell（init=/bin/bash 或 /bin/sh），請讓它繼續正常開機" ;;
  IN_GRUB)      fail password "$VM 停在開機選單，開機完成後才能用新密碼登入檢查"
                fail boot "$VM 停在開機選單（沒有按鍵，主控台也沒動），請選好項目開機" ;;
  *)            fail password "主控台上等不到登入提示，無法檢查密碼（$VM 可能還在開機，稍等再驗證）"
                fail boot "主控台上沒有出現 login: 提示（還在開機，或停在開機選單／其他畫面）" ;;
esac
