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
// 同時寫進 cloud-init 的 hosts 範本（PERSIST_HOSTS），重開機後才會保留：Multipass 的 DNS 要等那台
// 重開、重新要位址之後才查得到它的主機名稱，而重開是一台一台來的，先開好的主機開機時查不到還沒重開的
// （2026-12-08 實測：NFS 題 node01 開機掛 node02:/srv/nfs 失敗，3 次重開有 2 次學員設對卻被判錯）
function hostsScript(hosts) {
  const lines = hosts.map((h) => `${h.ip} ${[...new Set([h.name, h.hostname])].join(" ")}`).join("\n");
  return `set -eu
sed -i '/# lab-hosts$/d' /etc/hosts
while read -r line; do [ -n "$line" ] && echo "$line # lab-hosts" >> /etc/hosts; done <<'EOF'
${lines}
EOF
${PERSIST_HOSTS}`;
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

// ---------- 模擬考試：共用 base 與題目機器改名 ----------
// 題目機器在考試裡的名稱：q<題號兩位>-<原本的主機名稱>，例如第 5 題的 node01 → q05-node01（不會和題目內原本的名稱撞名）
export const examAlias = (index, host) => `q${String(index + 1).padStart(2, "0")}-${host}`;
// 題目的 cloud-init 設定的主機名稱（沒寫時用機器名稱）
export async function vmHostnames(lab) {
  const out = {};
  for (const v of lab.vms) {
    const text = v.cloudInit ? await fs.readFile(path.join(lab.dir, v.cloudInit), "utf8").catch(() => "") : "";
    out[v.name] = text.match(/^hostname:\s*([A-Za-z0-9-]+)\s*$/m)?.[1] || v.name;
  }
  return out;
}
// 把文字裡的主機名稱換成考試用的名稱（只換整個字；q05-node01 這種已換過的不會再換）
export function renameHosts(text, map) {
  const names = Object.keys(map).sort((a, b) => b.length - a.length);
  if (!names.length) return text;
  // 前後都不能緊接英數字、底線、連字號；後面接「.英數字」也不換（node01.example.com、base.txt），句尾的句點照換
  const re = new RegExp(`(?<![A-Za-z0-9_.-])(${names.join("|")})(?![A-Za-z0-9_-]|\\.[A-Za-z0-9])`, "g");
  return String(text).replace(re, (m) => map[m]);
}
// Multipass 讓 cloud-init 每次開機都用範本重寫 /etc/hosts（manage_etc_hosts: true），加的行重開機就不見。
// Multipass 的 DNS 不一定查得到主機名稱（要等那台重開、重新要位址之後），模擬考試改了名稱更是只剩 /etc/hosts 這幾行，
// 所以一般練習（hostsScript）與模擬考試都同時寫進範本（Ubuntu 用 hosts.debian.tmpl、Fedora 用 hosts.redhat.tmpl），重開機後才會保留。
const PERSIST_HOSTS = `for t in /etc/cloud/templates/hosts.debian.tmpl /etc/cloud/templates/hosts.redhat.tmpl; do
  [ -f "$t" ] || continue
  sed -i '/# lab-hosts$/d; /# exam-hosts$/d' "$t"
  grep -E '# (lab|exam)-hosts$' /etc/hosts >> "$t" || true
done
`;
// 題目機器：主機名稱改成考試名稱（重開機後也維持）；/etc/hosts 加上同一題各台的新名稱
// （原本的名稱保留，題目內的設定與驗收照常可用）；放入 base 的公鑰，讓考生從 base 用 ssh 連進來。
// hosts：[{ ip, alias, name, hostname }]；pub：base 的公鑰（解答自動測試時可不給）。
// 多台主機的題目：原本名稱那幾行（# lab-hosts）也用同一批位址重寫——練習機關機再開回來位址可能變，
// 新舊名稱要指到同一台。原本名稱的行放在前面，用位址反查時仍得到原本的名稱。
export function examRenameScript(alias, hosts, pub) {
  const lines = [`127.0.1.1 ${alias}`, ...hosts.map((h) => `${h.ip} ${h.alias}`)].join("\n");
  const relab = hosts.length > 1 && hosts.every((h) => h.name) ? hostsScript(hosts).replace(/^set -eu\n/, "") : "";
  return `set -eu
mkdir -p /etc/cloud/cloud.cfg.d
printf 'preserve_hostname: true\\n' > /etc/cloud/cloud.cfg.d/99-opskata-exam.cfg
hostnamectl set-hostname ${q(alias)}
# 同一題的主機之間用考試名稱互連時，第一次連不問主機指紋（原本的名稱已記錄過指紋，不受影響）
mkdir -p /etc/ssh/ssh_config.d
printf 'Host q*-*\\n  StrictHostKeyChecking accept-new\\n' > /etc/ssh/ssh_config.d/99-opskata-exam.conf
sed -i '/# exam-hosts$/d' /etc/hosts
${relab}while read -r line; do [ -n "$line" ] && echo "$line # exam-hosts" >> /etc/hosts; done <<'EOF'
${lines}
EOF
${PERSIST_HOSTS}${examMotd(alias)}${pub ? authorizeScript(pub) : ""}`;
}
// 考題主機的登入訊息：換掉題目 cloud-init 寫的練習模式說明（「看提示」「按驗證」在模擬考試不適用，標題也會透露題目類別）
function examMotd(alias) {
  return `cat > /etc/motd <<'EOF'

== opskata 模擬考試：${alias} ==
做完用 exit 回到 base。需要管理員權限時用 sudo（或 sudo -i）。
離開這一題後，主機記憶體不夠時這台會先關機保留（作答內容都在）；回到這一題要等約 30 秒開機。

EOF
`;
}
// 共用 base：/etc/hosts 寫入所有考題機器的名稱；連考題機器不問主機指紋（題目重建後指紋會變）
export function examBaseHostsScript(hosts) {
  const lines = hosts.map((h) => `${h.ip} ${h.alias}`).join("\n");
  return `set -eu
sed -i '/# exam-hosts$/d' /etc/hosts
while read -r line; do [ -n "$line" ] && echo "$line # exam-hosts" >> /etc/hosts; done <<'EOF'
${lines}
EOF
${PERSIST_HOSTS}# 寫在系統層的設定檔，不動考生自己的 ~/.ssh/config
mkdir -p /etc/ssh/ssh_config.d
cat > /etc/ssh/ssh_config.d/99-opskata-exam.conf <<'EOF'
# opskata 模擬考試：考題機器重建後指紋會變，不記錄也不詢問
Host q*-*
  StrictHostKeyChecking no
  UserKnownHostsFile /dev/null
  LogLevel ERROR
EOF
`;
}
export const EXAM_BASE_KEYGEN = KEYGEN;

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
