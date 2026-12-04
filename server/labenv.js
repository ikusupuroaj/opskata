// 練習環境的組裝與批改：網站後端（lifecycle.js、app.js）與解答自動測試（scripts/selftest-lab.js）共用，
// 兩邊走同一套程式，避免各寫一份、日後對不起來。
//
// 題目（lab.json）可用的環境欄位：
//   vms[].image     "24.04" 等 Ubuntu 版本，或 "fedora"（Fedora，SELinux enforcing）
//   vms[].disks     練習用磁碟，例如 ["1G","1G"]：在練習機裡用檔案模擬，開機自動接成 /dev/loop10、/dev/loop11…
//   vms[].nics      額外網卡張數（不設 IP），練習機裡會多出 ens4、ens5…
//   steps[].afterReboot  true＝這一步要「重開機後」才算數：批改時先檢查一次、重開機後再檢查一次，這一步取重開機後的結果
//   checks / solutions   多台主機時每台各自的驗收／解答腳本：{ "機器名稱": "檔名" }；沒寫時＝verifyOn 那台跑 check.sh／solution.sh
// 多台主機（vms 超過 1 台）時，建立後自動：各台 /etc/hosts 寫入彼此的名稱與位址、
// 終端機那台（通常是 base）產生 ssh 金鑰並放到其他各台，學員可直接 `ssh node01`（和實考一樣從 base 出發）。
import fs from "node:fs/promises";
import path from "node:path";
import { shellPrelude } from "./params.js";

// 額外網卡接到哪個 Multipass 網路。預設值是練習主機上實測可用的名稱；其他主機請先用 `multipass networks` 確認
export const EXTRA_NETWORK = process.env.LAB_EXTRA_NETWORK || "mpqemubrzone2";
export const LOOP_FIRST = 10; // 練習磁碟的第一個 loop 編號：避開系統（snap）自己用的 loop0～

export const sizeMb = (s) => {
  const m = String(s).match(/^(\d+(?:\.\d+)?)([MG])$/i);
  if (!m) throw new Error(`容量格式不對：${s}`);
  return Math.round(Number(m[1]) * (m[2].toUpperCase() === "G" ? 1024 : 1));
};

export const imageLabel = (image) => (image === "fedora" ? "Fedora" : /^\d/.test(image) ? `Ubuntu ${image}` : image);

// 練習磁碟放在練習機自己的硬碟裡，所以建立時硬碟要加大同樣的量
export function launchDiskMb(v) {
  return sizeMb(v.disk) + (v.disks || []).reduce((a, d) => a + sizeMb(d), 0);
}

// 交給環境驅動的建立參數。userData＝填好可變數字的 cloud-init 內容（字串），由驅動從標準輸入交給 Multipass：
// snap 版 Multipass 只讀得到家目錄，改從標準輸入傳就不受安裝位置（/var/lib/opskata）限制（2026-12-04 實測）
export function launchOptions(v, userData) {
  return { image: v.image, cpus: v.cpus, memory: v.memory, disk: `${launchDiskMb(v)}M`, userData, nics: v.nics || 0, network: EXTRA_NETWORK };
}

// 練習機初始設定的最後處理：題目指定了 hostname 時，補上 prefer_fqdn_over_hostname: false。
// Fedora 預設以完整網域名稱為準，會用 Multipass 的機器名稱（lpvm-…）蓋掉題目的 hostname（2026-12-03 實測）；Ubuntu 不受影響。
export function finalizeCloudInit(text) {
  if (!/^hostname:/m.test(text) || /^(fqdn|prefer_fqdn_over_hostname):/m.test(text)) return text;
  return text.replace(/\n*$/, "\n") + "# 由opskata 後端補上：主機名稱以 hostname 為準（Fedora 需要）\nprefer_fqdn_over_hostname: false\n";
}

// 練習磁碟：建立稀疏檔案（寫入才佔空間），並裝一個開機服務在掛載檔案系統之前把它們接成固定的 loop 裝置。
// 已實測（2026-12-03）：pvcreate／vgcreate、寫進 /etc/fstab 的掛載，重開機後都還在。
export function diskSetupScript(disks) {
  const sizes = disks.map((d) => `${sizeMb(d)}M`).join(" ");
  return `set -eu
mkdir -p /var/lib/lab-disks
i=0
for size in ${sizes}; do f=/var/lib/lab-disks/disk$i.img; [ -e "$f" ] || truncate -s "$size" "$f"; i=$((i+1)); done
cat > /usr/local/sbin/lab-disks <<'EOF'
#!/bin/sh
# opskata：把練習磁碟（/var/lib/lab-disks/*.img）接成 /dev/loop${LOOP_FIRST} 起的固定裝置
n=${LOOP_FIRST}
for f in /var/lib/lab-disks/disk*.img; do
  [ -e "$f" ] || continue
  [ -b /dev/loop$n ] || mknod -m 660 /dev/loop$n b 7 $n
  losetup /dev/loop$n >/dev/null 2>&1 || losetup /dev/loop$n "$f"
  n=$((n+1))
done
EOF
chmod 755 /usr/local/sbin/lab-disks
cat > /etc/systemd/system/lab-disks.service <<'EOF'
[Unit]
Description=Practice disks (file-backed loop devices)
DefaultDependencies=no
After=systemd-remount-fs.service systemd-udevd.service
Before=local-fs-pre.target
Wants=local-fs-pre.target
[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/usr/local/sbin/lab-disks
[Install]
WantedBy=local-fs.target
EOF
systemctl daemon-reload
systemctl enable --now lab-disks.service
for n in $(seq ${LOOP_FIRST} $((${LOOP_FIRST} + i - 1))); do losetup /dev/loop$n >/dev/null; done
`;
}

const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

// 多台主機：各台 /etc/hosts 寫入彼此的位址；終端機那台產生金鑰並放到其他各台
function hostsScript(hosts) {
  const lines = hosts.map((h) => `${h.ip} ${[...new Set([h.name, h.hostname])].join(" ")}`).join("\n");
  return `set -eu
sed -i '/# lab-hosts$/d' /etc/hosts
while read -r line; do [ -n "$line" ] && echo "$line # lab-hosts" >> /etc/hosts; done <<'EOF'
${lines}
EOF
`;
}
const KEYGEN = `set -eu
u=ubuntu; h=$(getent passwd $u | cut -d: -f6)
install -d -m 700 -o $u -g $u "$h/.ssh"
[ -e "$h/.ssh/id_ed25519" ] || sudo -u $u ssh-keygen -q -t ed25519 -N '' -C "$u@lab" -f "$h/.ssh/id_ed25519"
echo "PUBKEY $(cat "$h/.ssh/id_ed25519.pub")"
hostname -s | sed 's/^/HOSTNAME /'
`;
const authorizeScript = (pub) => `set -eu
u=ubuntu; h=$(getent passwd $u | cut -d: -f6)
install -d -m 700 -o $u -g $u "$h/.ssh"
touch "$h/.ssh/authorized_keys"
grep -qxF ${q(pub)} "$h/.ssh/authorized_keys" || echo ${q(pub)} >> "$h/.ssh/authorized_keys"
chown $u:$u "$h/.ssh/authorized_keys"; chmod 600 "$h/.ssh/authorized_keys"
hostname -s | sed 's/^/HOSTNAME /'
`;
const knownHostsScript = (names) => `set -eu
u=ubuntu; h=$(getent passwd $u | cut -d: -f6)
for n in ${names.map(q).join(" ")}; do ssh-keyscan -T 5 "$n" 2>/dev/null; done > "$h/.ssh/known_hosts.lab"
cat "$h/.ssh/known_hosts.lab" >> "$h/.ssh/known_hosts"; rm -f "$h/.ssh/known_hosts.lab"
chown $u:$u "$h/.ssh/known_hosts"; chmod 644 "$h/.ssh/known_hosts"
`;

async function mustExec(driver, vmName, script, what) {
  const r = await driver.execScript(vmName, script);
  if (r.code !== 0) throw new Error(`${vmName} ${what}失敗：${(r.stderr || r.stdout || "").trim().slice(-300)}`);
  return r.stdout || "";
}

/**
 * 建立並完成初始設定之後的組裝：練習磁碟、多台主機互連。
 * @param driver 環境驅動（execScript、info）
 * @param lab 題目（vms[].vmName 已填好實際機器名稱）
 * @param log 進度訊息
 */
export async function provision(driver, lab, log = () => {}) {
  for (const v of lab.vms) {
    if (v.disks?.length) {
      log(`在 ${v.vmName} 準備 ${v.disks.length} 顆練習磁碟…`);
      await mustExec(driver, v.vmName, diskSetupScript(v.disks), "準備練習磁碟");
    }
  }
  if (lab.vms.length < 2) return;
  log("設定主機之間的連線（名稱與 ssh 金鑰）…");
  const term = lab.vms.find((v) => v.name === lab.terminal) || lab.vms[0];
  const out = await mustExec(driver, term.vmName, KEYGEN, "產生 ssh 金鑰");
  const pub = out.match(/^PUBKEY (.+)$/m)?.[1];
  if (!pub) throw new Error(`${term.vmName} 沒有回傳 ssh 公鑰`);
  const hosts = [];
  for (const v of lab.vms) {
    const info = await driver.info(v.vmName);
    const ip = info?.ipv4?.[0];
    if (!ip) throw new Error(`查不到 ${v.vmName} 的位址`);
    const o = v === term ? out : await mustExec(driver, v.vmName, authorizeScript(pub), "放入 ssh 金鑰");
    hosts.push({ name: v.name, ip, hostname: o.match(/^HOSTNAME (\S+)$/m)?.[1] || v.name });
  }
  for (const v of lab.vms) await mustExec(driver, v.vmName, hostsScript(hosts), "寫入主機名稱");
  await mustExec(driver, term.vmName, knownHostsScript(hosts.filter((h) => h.name !== term.name).map((h) => h.name)), "記錄主機指紋");
}

// ---------- 批改 ----------
export const needsReboot = (lab) => lab.steps.some((s) => s.afterReboot === true);

// 每台主機各自的驗收／解答腳本：{ 機器名稱: 檔名 }
export function scriptsOf(lab, kind) {
  const map = kind === "check" ? lab.checks : lab.solutions;
  if (map && Object.keys(map).length) return map;
  return { [lab.verifyOn || lab.vms[0].name]: kind === "check" ? "check.sh" : "solution.sh" };
}

const parse = (out, into) => {
  let n = 0;
  for (const line of (out || "").split("\n")) {
    const m = line.match(/^(PASS|FAIL)\s+(\S+)\s+(.*)$/);
    if (m) {
      // 多台主機輸出同一個步驟時合併：任何一台不通過就不通過，說明串起來
      const prev = into[m[2]];
      const cur = { pass: m[1] === "PASS", message: m[3] };
      into[m[2]] = prev ? { pass: prev.pass && cur.pass, message: `${prev.message}；${cur.message}` } : cur;
      n++;
    }
  }
  return n;
};

/**
 * 在各台主機跑驗收腳本並合併結果。任何一台沒有正常輸出就回傳 null（＝批改失敗，不是 0 分）。
 * @returns {Promise<{results:object}|{results:null, problem:string}>}
 */
export async function runChecks(driver, lab, params, execOpts) {
  const results = {};
  for (const [name, file] of Object.entries(scriptsOf(lab, "check"))) {
    const v = lab.vms.find((x) => x.name === name);
    const script = await fs.readFile(path.join(lab.dir, file), "utf8");
    const r = await driver.execScript(v.vmName, shellPrelude(params) + script, execOpts);
    if (!parse(r.stdout, results)) return { results: null, problem: `${v.vmName}: code=${r.code} stderr=${(r.stderr || "").slice(0, 500)}` };
  }
  return { results };
}

// 執行標準解答（解答自動測試用）
export async function runSolutions(driver, lab, params, execOpts) {
  const problems = [];
  for (const [name, file] of Object.entries(scriptsOf(lab, "solution"))) {
    const v = lab.vms.find((x) => x.name === name);
    const r = await driver.execScript(v.vmName, shellPrelude(params) + (await fs.readFile(path.join(lab.dir, file), "utf8")), execOpts);
    if (r.code !== 0) problems.push(`${v.vmName} 的標準解答執行失敗（結束碼 ${r.code}）：${(r.stderr || "").trim().slice(-500)}`);
  }
  return problems;
}

// 重開這一題所有練習機，並等到每台都能執行指令、開機流程跑完（下一步的批改要能跑）
export async function rebootAll(driver, lab, log = () => {}) {
  log("重開練習機，檢查設定能不能撐過重開機…");
  // allSettled：一台失敗也等其他台重開完，避免回報時還有機器在重開
  const settled = await Promise.allSettled(lab.vms.map((v) => driver.restart(v.vmName)));
  settled.forEach((x, i) => {
    const r = x.status === "fulfilled" ? x.value : { code: -1, stderr: String(x.reason?.message || x.reason) };
    if (r.code !== 0) throw new Error(`${lab.vms[i].vmName} 重開機失敗：${(r.stderr || "").trim().slice(-300)}`);
  });
  for (const v of lab.vms) {
    let ok = false;
    for (let i = 0; i < 12 && !ok; i++) {
      // is-system-running --wait：等開機流程跑完（結束碼非 0 只代表有服務失敗，例如學員自己的設定錯，不影響批改）
      // 自己設 40 秒上限：學員留下卡住的服務時，不要每次都等到執行逾時（60 秒）
      const r = await driver.execScript(v.vmName, "timeout 40 systemctl is-system-running --wait >/dev/null 2>&1 || true\n");
      ok = r.code === 0;
      if (!ok) await new Promise((res) => setTimeout(res, driver.retryDelayMs ?? 5000));
    }
    if (!ok) throw new Error(`${v.vmName} 重開機後沒有回應`);
  }
  log("重開機完成");
}

/**
 * 完整批改：有「重開機後才算數」的步驟時，先檢查一次 → 重開機 → 再檢查一次，
 * 一般步驟取重開機前的結果、afterReboot 步驟取重開機後的結果（一般步驟可能檢查只在執行中才有的狀態）。
 * @param opts.reboot 重開機的做法（網站後端傳入有「處理中」保護的版本）；預設直接 rebootAll
 */
export async function verifyLab(driver, lab, params, { reboot, execOpts } = {}) {
  const first = await runChecks(driver, lab, params, execOpts);
  if (!first.results || !needsReboot(lab)) return first;
  await (reboot ? reboot() : rebootAll(driver, lab));
  const second = await runChecks(driver, lab, params, execOpts);
  if (!second.results) return second;
  const results = { ...first.results };
  for (const s of lab.steps) if (s.afterReboot && second.results[s.id]) results[s.id] = second.results[s.id];
  for (const s of lab.steps) if (s.afterReboot && !second.results[s.id]) results[s.id] = { pass: false, message: "重開機後驗收沒有輸出這一步的結果" };
  return { results };
}
