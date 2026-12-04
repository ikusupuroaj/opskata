#!/usr/bin/env bash
# 驗收腳本：只讀取系統狀態，不修改任何東西。輸出格式：PASS|FAIL <步驟 id> <說明>
# 可變數字（後端會在最前面加上）：P_dir、P_bool
set -u
pass() { echo "PASS $1 $2"; }
fail() { echo "FAIL $1 $2"; }
DIR=$P_dir; BOOL=$P_bool; F=$DIR/index.html; T=httpd_sys_content_t

mode=$(getenforce 2>/dev/null)
cfg=$(sed -n 's/^SELINUX=//p' /etc/selinux/config 2>/dev/null)
if [[ "$mode" == Enforcing && "$cfg" == enforcing ]]; then pass mode "SELinux 是 Enforcing，設定檔也是 enforcing"
else fail mode "目前模式 ${mode:-未知}、設定檔 SELINUX=${cfg:-未設定}；兩者都要是 enforcing"; fi

# 目錄本身與底下的檔案都要對（只登記「目錄/.*」會漏掉目錄本身）
typ() { stat -c %C "$1" 2>/dev/null | cut -d: -f3; }
rul() { matchpathcon -n "$1" 2>/dev/null | cut -d: -f3; }
cur=$(typ "$F"); rule=$(rul "$F")
[[ "$(typ "$DIR")" == "$T" ]] || cur="目錄 $DIR 本身是 $(typ "$DIR")"
[[ "$(rul "$DIR")" == "$T" ]] || rule="目錄 $DIR 本身是 $(rul "$DIR")"
code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 http://localhost/ 2>/dev/null)
ctx_ok() { [[ "$cur" == "$T" && "$rule" == "$T" ]]; }
if [[ "$cur" != "$T" ]]; then fail context "$F 的類型是「${cur:-沒有檔案}」，應為 $T"
elif [[ "$rule" != "$T" ]]; then fail context "檔案類型對了，但 SELinux 規則認定的類型是「${rule:-未知}」（只用 chcon 改的，重新標記時會被改回去；要用 semanage fcontext 登記）"
elif [[ "$mode" != Enforcing ]]; then fail context "類型正確，但 SELinux 不是 Enforcing，無法確認網站在強制模式下能讀"
elif [[ "$code" != 200 ]]; then fail context "類型正確，但 http://localhost/ 回 ${code:-無回應}（httpd 有在執行嗎？）"
else pass context "$DIR 已用規則標成 $T，網站在 Enforcing 下回 200"; fi

now=$(getsebool "$BOOL" 2>/dev/null | awk '{print $3}')
saved=$(semanage boolean -l -C 2>/dev/null | awk -v b="$BOOL" '$1==b' | grep -c .)
if [[ "$now" == on && "$saved" -ge 1 ]]; then pass bool "$BOOL 已開啟並永久保存"
elif [[ "$now" == on ]]; then fail bool "$BOOL 目前開啟，但沒有永久保存（setsebool 要加 -P）"
else fail bool "$BOOL 目前是 ${now:-未知}，應為 on"; fi

# 重開機後 httpd 可能晚幾秒才起來：最多再等 20 秒
all_ok() { [[ "$(getenforce 2>/dev/null)" == Enforcing ]] && ctx_ok && [[ "$(getsebool "$BOOL" 2>/dev/null | awk '{print $3}')" == on ]] \
  && [[ "$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 http://localhost/ 2>/dev/null)" == 200 ]]; }
ok=0; for _ in $(seq 1 10); do all_ok && { ok=1; break; }; sleep 2; done
if (( ok )); then pass persist "重開機後仍是 Enforcing、網站回 200、$BOOL 仍開啟"
else fail persist "重開機後模式、標籤、boolean 或網站有一項不對（setenforce、chcon、不加 -P 的 setsebool 都只在當下有效）"; fi
