// 環境驅動：Multipass。之後要換成雲端 VM 或其他後端時，實作同樣的函式即可。
//
// 穩定性設計（2026-12-04，段 7c）：Multipass 1.17 的背景服務會在「新機剛開機、它重建 ssh 連線」時，
// 被同時送來的指令（list、info、exec）弄當（上游 canonical/multipass#5476、#5499，尚未修）。所以本檔：
//   1. 所有 multipass 指令排隊，一次只跑一個；
//   2. 有機器在開機（launch／start／restart 到確認可以 ssh 為止）時，不送 list／info，改用本檔記住的狀態；
//   3. 進練習機做事（初始設定等待、驗收、改名、終端機）改由 opskata 自己的金鑰直接 ssh，不經過 Multipass；
//      金鑰在建立時由 cloud-init 放進預設帳號。沒有這把金鑰的舊練習機自動退回 multipass exec／shell；
//   4. 偵測到「連不上 Multipass」就標成服務中斷，背景每 3 秒探一次，恢復後通知（onRecover）。
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const NAME_RE = /^lpvm-[a-z0-9-]{1,50}$/; // 只操作本專案建立的 VM（前綴 lpvm-），避免誤動到其他 VM
let nameRe = NAME_RE;

function check(name) {
  if (!nameRe.test(name)) throw new Error(`不合法的 VM 名稱：${name}`);
}

// 給 scripts/selftest-lab.js 用：它的測試機以 lptest- 開頭（後端不會當孤兒刪掉），改用這個前綴的名稱檢查。
// 只能在獨立的測試程序裡呼叫，網站後端不呼叫。listLabVms 仍只列 lpvm-。
export function useNamePattern(re) {
  nameRe = re;
}

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

// ---------- 啟動設定：opskata 自己的 ssh 金鑰 ----------
let KEY = null; // 私鑰路徑；null＝沒有金鑰（一律走 Multipass）
let PUB = null;
/** 後端與 selftest 啟動時呼叫：準備 <資料夾>/ssh/id_ed25519（沒有就產生）。失敗不擋啟動，只是不走直接 ssh。 */
export function init({ dataDir = process.env.OPSKATA_DATA || path.join(ROOT, "state") } = {}) {
  try {
    const dir = path.join(dataDir, "ssh");
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const key = path.join(dir, "id_ed25519");
    if (!fs.existsSync(key)) {
      const r = spawnSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-C", "opskata", "-f", key], { stdio: "ignore" });
      if (r.status !== 0) throw new Error("ssh-keygen 失敗");
    }
    PUB = fs.readFileSync(`${key}.pub`, "utf8").trim();
    KEY = key;
  } catch (err) {
    KEY = PUB = null;
    console.error(`[${new Date().toISOString()}] 沒辦法準備 opskata 的 ssh 金鑰（${err.message}），進練習機一律經過 Multipass`);
  }
  return { key: KEY, pub: PUB };
}
export const publicKey = () => PUB;

// ---------- 執行外部程式 ----------
function spawnRun(cmd, args, { input, timeoutMs = 15 * 60 * 1000, onLine } = {}) {
  return new Promise((resolve) => {
    const p = spawn(cmd, args, { stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let killer;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      p.kill("SIGTERM");
      killer = setTimeout(() => p.kill("SIGKILL"), 5000); // 不理 SIGTERM 就強制結束，避免永遠等下去
    }, timeoutMs);
    p.stdin.on("error", () => {}); // 子程序先結束時寫入會 EPIPE，結果以 close 的結束碼為準
    const feed = (chunk, isErr) => {
      const s = chunk.toString();
      if (isErr) stderr += s;
      else stdout += s;
      if (onLine)
        s.split(/[\r\n]+/)
          .map((l) => l.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "").replace(/[\x00-\x1f\x7f]/g, "").replace(/^[|/\\-]\s*/, "").trim())
          .filter((l) => l.length > 1 && !l.includes(MARK)) // 去掉 multipass 的轉圈圈字元、ssh 連線記號
          .forEach(onLine);
    };
    p.stdout.on("data", (c) => feed(c, false));
    p.stderr.on("data", (c) => feed(c, true));
    p.on("close", (code) => {
      clearTimeout(timer);
      clearTimeout(killer);
      resolve({ code: timedOut ? -1 : code, stdout, stderr: timedOut ? `${stderr}（超過 ${Math.round(timeoutMs / 1000)} 秒沒有完成，已強制結束）` : stderr, timedOut });
    });
    p.on("error", (e) => {
      clearTimeout(timer);
      clearTimeout(killer);
      resolve({ code: -1, stdout, stderr: String(e) });
    });
    if (input !== undefined) p.stdin.end(input);
    else p.stdin.end();
  });
}

// ---------- Multipass 服務狀態（中斷偵測與恢復） ----------
const DOWN_RE = /cannot connect to the multipass socket|multipass_socket|failed to connect to .*multipass|The Multipass daemon|multipassd.*not running/i;
const health = { down: false, since: null, lastError: null };
const recoverHooks = new Set();
let prober = null;
export function serviceHealth() {
  return { ...health };
}
/** Multipass 從中斷恢復時呼叫 cb（lifecycle 用來重新同步）。回傳取消函式。 */
export function onRecover(cb) {
  recoverHooks.add(cb);
  return () => recoverHooks.delete(cb);
}
function markDown(err) {
  health.lastError = String(err).trim().slice(0, 300);
  if (health.down) return;
  health.down = true;
  health.since = Date.now();
  known.fresh = false;
  console.error(`[${new Date().toISOString()}] Multipass 服務沒有回應（${health.lastError}），開始自動等待恢復`);
  prober = setInterval(probe, PROBE_MS);
  prober.unref?.();
}
let PROBE_MS = 3000;
let probing = false;
async function probe() {
  if (probing) return;
  probing = true;
  try {
    // 也走隊伍（插隊）：服務恢復的那一刻，不和其他指令同時進去
    const r = await queued(() => spawnRun("multipass", ["version"], { timeoutMs: 10000 }), "quick");
    if (r.code === 0 && /multipassd/.test(r.stdout)) markUp();
  } finally {
    probing = false;
  }
}
function markUp() {
  if (!health.down) return;
  const was = health.since;
  health.down = false;
  health.since = null;
  clearInterval(prober);
  prober = null;
  known.fresh = false;
  console.log(`[${new Date().toISOString()}] Multipass 服務已恢復（中斷 ${Math.round((Date.now() - was) / 1000)} 秒）`);
  // 等目前這個指令做完再通知：否則恢復後的處理拿到的會是「記住的狀態」，看不出哪台停了
  setImmediate(() => {
    for (const cb of recoverHooks) {
      try {
        cb();
      } catch (err) {
        console.error(`恢復後處理失敗：${err.message}`);
      }
    }
  });
}
/** 等 Multipass 恢復，最多 ms 毫秒。回傳是否已恢復。 */
export async function waitService(ms = 5 * 60 * 1000) {
  const end = Date.now() + ms;
  while (health.down && Date.now() < end) {
    await probe();
    if (health.down) await sleep(Math.min(PROBE_MS, Math.max(0, end - Date.now())));
  }
  return !health.down;
}

// ---------- 排隊：一次只跑一個 multipass 指令 ----------
// 只有一條隊伍，任何時候最多一個 multipass 指令在跑（上游回報：指令同時進來是崩潰的觸發條件之一）。
// 關機、刪除（lane: "quick"）插隊排到最前面：記憶體吃緊要關機時不用排在一串查詢後面，但仍等目前那個指令做完。
const Q = { tasks: [], busy: false };
let inFlight = 0;
function queued(fn, lane = "main") {
  inFlight++;
  return new Promise((resolve, reject) => {
    const t = { fn, resolve, reject };
    if (lane === "quick") {
      // 排在其他插隊的後面（先來先做），但在一般指令前面
      let i = 0;
      while (i < Q.tasks.length && Q.tasks[i].quick) i++;
      t.quick = true;
      Q.tasks.splice(i, 0, t);
    } else Q.tasks.push(t);
    pump();
  });
}
async function pump() {
  if (Q.busy) return;
  const t = Q.tasks.shift();
  if (!t) return;
  Q.busy = true;
  try {
    t.resolve(await t.fn());
  } catch (err) {
    t.reject(err);
  } finally {
    Q.busy = false;
    inFlight--;
    pump();
  }
}
const PROBE_CMDS = new Set(["list", "info", "version"]);
// 匯出給 scripts/selftest-lab.js 用（它的測試機用 lptest- 開頭，不經過本檔的 lpvm- 名稱限制）
export function run(args, { lane = "main", ...opts } = {}) {
  return queued(async () => {
    const r = await spawnRun("multipass", args, opts);
    if (r.code !== 0 && DOWN_RE.test(r.stderr)) {
      markDown(r.stderr);
      r.serviceDown = true;
    } else if (r.timedOut && PROBE_CMDS.has(args[0])) {
      markDown(`multipass ${args[0]} 沒有回應（逾時）`); // 背景服務卡住（收連線但不回應）也算中斷
      r.serviceDown = true;
    } else if (r.code === 0) markUp();
    return r;
  }, lane);
}

// ---------- 記住的狀態：開機期間不問 Multipass ----------
// known.vms：name -> { name, state, ipv4 }；fresh＝最近一次真的問過 Multipass 之後沒有可疑事件
const known = { vms: new Map(), at: 0, fresh: false };
const booting = new Map(); // name -> 截止時間（ms）：這台正在開機，不能讓 Multipass 碰它的 ssh 連線
const BOOT_MAX_MS = 12 * 60 * 1000;
const SETTLE_MS = 10000; // 確認可以 ssh 之後再多等一下，讓 Multipass 自己的連線檢查先做完
function markBooting(name) {
  booting.set(name, Date.now() + BOOT_MAX_MS);
}
function settled(name) {
  if (booting.has(name)) booting.set(name, Date.now() + SETTLE_MS);
}
/** 呼叫端放棄這台的後續流程（例如建立途中別台失敗）：解除「開機中」，不要讓盤點停擺 12 分鐘 */
export function settle(name) {
  settled(name);
}
function anyBooting() {
  const now = Date.now();
  for (const [n, until] of booting) if (until < now) booting.delete(n);
  return booting.size > 0;
}
export function isBooting(name) {
  anyBooting();
  return booting.has(name);
}
function remember(name, patch) {
  if (patch === null) known.vms.delete(name);
  else known.vms.set(name, { ...(known.vms.get(name) || { name, state: "Unknown", ipv4: [] }), ...patch });
}
function snapshotKnown() {
  const out = [...known.vms.values()].filter((v) => NAME_RE.test(v.name)).map((v) => ({ ...v }));
  out.stale = true;
  return out;
}

// 列出本專案的 VM（名稱以 lpvm- 開頭）：[{ name, state, ipv4 }]
// 有機器在開機、或前面有指令在跑時，回傳記住的狀態（陣列帶 stale=true；呼叫端不可據此刪機器）。
// 讀不到時回傳 null，呼叫端不可當成「沒有 VM」。
export async function listLabVms() {
  if (health.down) return null;
  if (anyBooting() || inFlight > 0) return known.at ? snapshotKnown() : null;
  const r = await run(["list", "--format", "json"], { timeoutMs: 30000 });
  if (r.code !== 0) return null;
  try {
    const all = JSON.parse(r.stdout).list || [];
    // 排隊期間有機器開始開機：這份清單可能是開機前的，照樣更新，但不覆蓋開機中的那台
    const seen = new Set();
    for (const v of all) {
      seen.add(v.name);
      if (!booting.has(v.name)) remember(v.name, { state: v.state, ipv4: v.ipv4 || [] });
    }
    for (const n of [...known.vms.keys()]) if (!seen.has(n) && !booting.has(n)) remember(n, null);
    known.at = Date.now();
    known.fresh = true;
    return all.filter((v) => NAME_RE.test(v.name)).map((v) => ({ name: v.name, state: v.state, ipv4: v.ipv4 || [] }));
  } catch {
    return null;
  }
}

// ---------- 找練習機的位址（不經過 Multipass） ----------
// qemu 的指令列有 /vault/instances/<名稱>/ 與 mac=…（/proc/<pid>/cmdline 一般帳號可讀，2026-12-04 實測），
// 再從核心的鄰居表（ip neigh）用 MAC 找 IP。找不到再用記住的清單，最後才問 Multipass。
let PROC = "/proc";
export function _setProcRoot(p) {
  PROC = p; // 測試用
}
function qemuProcs() {
  const out = [];
  let dirs = [];
  try {
    dirs = fs.readdirSync(PROC);
  } catch {
    return out;
  }
  for (const d of dirs) {
    if (!/^\d+$/.test(d)) continue;
    let cmd;
    try {
      cmd = fs.readFileSync(`${PROC}/${d}/cmdline`, "utf8");
    } catch {
      continue;
    }
    if (!cmd.includes("qemu-system")) continue;
    const parts = cmd.split("\0");
    const inst = cmd.match(/\/vault\/instances\/([^/\0]+)\//);
    if (!inst) continue;
    const mac = cmd.match(/mac=([0-9a-f:]{17})/i);
    const mi = parts.indexOf("-m");
    let rssMb = null;
    try {
      const m = fs.readFileSync(`${PROC}/${d}/status`, "utf8").match(/VmRSS:\s+(\d+) kB/);
      if (m) rssMb = Math.round(Number(m[1]) / 1024);
    } catch {
      /* 程序剛好結束 */
    }
    out.push({ pid: Number(d), name: inst[1], mac: mac ? mac[1].toLowerCase() : null, allocMb: mi >= 0 ? sizeToMb(parts[mi + 1]) : null, rssMb });
  }
  return out;
}
function sizeToMb(s) {
  const m = String(s || "").match(/^(\d+(?:\.\d+)?)([KMGT]?)i?B?$/i);
  if (!m) return null;
  const n = Number(m[1]);
  return Math.round({ K: n / 1024, M: n, G: n * 1024, T: n * 1024 * 1024, "": n }[m[2].toUpperCase()]);
}
function neighIp(mac) {
  const r = spawnSync("ip", ["-4", "neigh", "show"], { encoding: "utf8", timeout: 5000 });
  if (r.status !== 0) return null;
  // 新版 iproute2（Ubuntu 26.04 實測）每行結尾多一個空格，不去掉的話整行比對不到（2026-12-08 實考抓到）
  for (const line of r.stdout.split("\n").map((l) => l.trim())) {
    const m = line.match(/^(\d+\.\d+\.\d+\.\d+) .*lladdr ([0-9a-f:]{17})(?: \S+)* (\S+)$/i);
    if (m && m[2].toLowerCase() === mac && !/FAILED|INCOMPLETE/.test(m[3])) return m[1];
  }
  return null;
}
// 剛開好的練習機還沒跟主機講過話，鄰居表裡沒有它：對 Multipass 網段每個位址送一個 UDP 小封包（丟到 discard 埠），
// 核心為了送出去會先問位址（ARP），練習機回應後鄰居表就有了。完全不經過 Multipass。最多 5 秒做一次。
let lastSweep = 0;
async function sweepNeigh() {
  if (Date.now() - lastSweep < 5000) return false;
  lastSweep = Date.now();
  const r = spawnSync("ip", ["-4", "-o", "addr", "show"], { encoding: "utf8", timeout: 5000 });
  if (r.status !== 0) return false;
  const nets = [];
  for (const line of r.stdout.split("\n")) {
    const m = line.match(/^\d+:\s+(mpqemubr\S*)\s+inet (\d+\.\d+\.\d+)\.(\d+)\/(\d+)/);
    if (m && Number(m[4]) >= 24) nets.push({ pre: m[2], self: Number(m[3]) });
  }
  if (!nets.length) return false;
  const { createSocket } = await import("node:dgram");
  const sock = createSocket("udp4");
  sock.on("error", () => {});
  const buf = Buffer.from([0]);
  for (const n of nets) for (let h = 2; h < 255; h++) if (h !== n.self) sock.send(buf, 9, `${n.pre}.${h}`, () => {});
  await sleep(1500);
  sock.close();
  return true;
}
const ipCache = new Map(); // name -> ip
export async function ipOf(name, { allowAsk = true } = {}) {
  const p = qemuProcs().find((x) => x.name === name);
  if (p?.mac) {
    let ip = neighIp(p.mac);
    if (!ip && (await sweepNeigh())) ip = neighIp(p.mac);
    if (ip) {
      ipCache.set(name, ip);
      return ip;
    }
  }
  const k = known.vms.get(name)?.ipv4?.[0];
  if (k) return k;
  if (ipCache.has(name) && p) return ipCache.get(name);
  if (!allowAsk || health.down || booting.has(name)) return null;
  const r = await run(["info", name, "--format", "json"], { timeoutMs: 30000 });
  if (r.code !== 0) return null;
  try {
    const i = JSON.parse(r.stdout).info?.[name];
    if (i) remember(name, { state: i.state, ipv4: i.ipv4 || [] });
    return i?.ipv4?.[0] ?? null;
  } catch {
    return null;
  }
}

/** 相容舊介面：只提供呼叫端用到的 state 與 ipv4。 */
export async function info(name) {
  check(name);
  const ip = await ipOf(name);
  const k = known.vms.get(name);
  if (!ip && !k) return null;
  return { state: k?.state ?? "Running", ipv4: ip ? [ip, ...(k?.ipv4 || []).filter((x) => x !== ip)] : k?.ipv4 || [] };
}

/** 主機上所有 Multipass 機器的記憶體：[{ name, allocMb（分配量）, rssMb（目前實際用量） }] */
export function vmMemory() {
  return qemuProcs().map(({ name, allocMb, rssMb }) => ({ name, allocMb, rssMb }));
}

// ---------- 直接 ssh 進練習機 ----------
const SSH_OPTS = ["-o", "IdentitiesOnly=yes", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=no", "-o", "UserKnownHostsFile=/dev/null", "-o", "LogLevel=ERROR", "-o", "ConnectTimeout=8", "-o", "ServerAliveInterval=10", "-o", "ServerAliveCountMax=3"];
// 「進不去練習機」和「進去了、但指令失敗或跑太久」要分開：遠端一開始先往 stderr 印一個記號，
// 有記號＝連上了（之後的結束碼、逾時都是指令本身的結果，例如驗收腳本被考生的設定卡住）；沒有＝進不去。
const MARK = "__opskata_ssh_ok__";
const CUT_RE = /Connection (closed|reset)|Broken pipe|not responding|Timeout, server/i;
async function sshRun(name, remote, opts = {}) {
  if (!KEY) return { code: -1, stdout: "", stderr: "沒有 opskata 金鑰", transport: true, noAddr: true };
  const ip = await ipOf(name, { allowAsk: !anyBooting() });
  if (!ip) return { code: -1, stdout: "", stderr: "找不到練習機位址", transport: true, noAddr: true };
  const r = await spawnRun("ssh", ["-i", KEY, ...SSH_OPTS, `ubuntu@${ip}`, "--", `echo ${MARK} >&2; ${remote}`], opts);
  const connected = r.stderr.includes(MARK);
  r.stderr = r.stderr.replace(new RegExp(`${MARK}\\r?\\n?`), "");
  // 連上後連線才斷（例如練習機被連帶關掉）：也是進不去，不是腳本結果
  if (!connected || (r.code === 255 && CUT_RE.test(r.stderr))) r.transport = true;
  return r;
}

// 以 root 執行一段腳本。腳本先存成練習機裡的暫存檔再執行、執行完刪除（不留在練習機裡）；
// 不直接用 bash -s，因為腳本裡會讀標準輸入的指令（ssh、read…）會把還沒執行的腳本內容吃掉（2026-12-03 實測）。
export const EXEC_WRAPPER = 'f=$(mktemp) || exit 97; trap \'rm -f "$f"\' EXIT; cat > "$f"; bash "$f" < /dev/null';
/**
 * 回傳 { code, stdout, stderr, via:"ssh"|"multipass", transport? }。
 * transport=true 表示「進不去練習機」（不是腳本本身失敗）：批改時不可當成答錯。
 */
export async function execScript(name, script, { timeoutMs = 60000 } = {}) {
  check(name);
  const r = await sshRun(name, `sudo bash -c ${shq(EXEC_WRAPPER)}`, { input: script, timeoutMs });
  if (!r.transport) return { ...r, via: "ssh" };
  // 退路：沒有金鑰的舊練習機、或 ssh 被題目改壞。開機中的機器不能經過 Multipass（會弄當它）
  // 任何一台開機中都不送 exec：開機中的那台被別的指令打到也會弄當服務
  if (health.down || isBooting(name) || anyBooting()) return { ...r, via: "ssh", transport: true };
  const m = await run(["exec", name, "--", "sudo", "bash", "-c", EXEC_WRAPPER], { input: script, timeoutMs });
  if (m.serviceDown || m.timedOut || (m.code !== 0 && /ssh connection failed|instance .* is not running|does not exist/i.test(m.stderr))) m.transport = true;
  return { ...m, via: "multipass" };
}

// 等可以 ssh 進去（開機後）。最多 ms 毫秒。
async function waitSsh(name, ms = 3 * 60 * 1000) {
  if (!KEY) return false;
  const end = Date.now() + ms;
  let authFails = 0;
  while (Date.now() < end) {
    const r = await sshRun(name, "true", { timeoutMs: 20000 });
    if (r.code === 0) return true;
    if (/Permission denied/i.test(r.stderr) && ++authFails >= 3) return false; // 沒有我們的金鑰（舊機器）
    await sleep(2000);
  }
  return false;
}

// nics：額外網卡張數，接到 network（Multipass 網路名稱），不設 IP（mode=manual）
export function launchArgs(name, { image, cpus, memory, disk, userData, nics = 0, network }) {
  const args = ["launch", image, "--name", name, "--cpus", String(cpus), "--memory", memory, "--disk", disk];
  if (userData) args.push("--cloud-init", "-"); // 內容從標準輸入送（見 launch）
  for (let i = 0; i < nics; i++) args.push("--network", `name=${network},mode=manual`);
  return args;
}

/** 在 cloud-init 加上 opskata 的公鑰（放進預設帳號 ubuntu）。題目自己有 ssh_authorized_keys 時接在它的清單裡。 */
export function withOpskataKey(userData, pub = PUB) {
  if (!pub) return userData;
  const item = `  - ${pub}`;
  if (!userData) return `#cloud-config\nssh_authorized_keys:\n${item}\n`;
  if (/^ssh_authorized_keys:\s*$/m.test(userData)) return userData.replace(/^ssh_authorized_keys:\s*$/m, (m) => `${m}\n${item}`);
  return `${userData.replace(/\n*$/, "\n")}# 由 opskata 後端補上：opskata 自己進練習機用的金鑰\nssh_authorized_keys:\n${item}\n`;
}

export async function launch(name, opts, onLine) {
  check(name);
  markBooting(name);
  const userData = withOpskataKey(opts.userData);
  const r = await run(launchArgs(name, { ...opts, userData }), { onLine, input: userData || undefined });
  if (r.code === 0) remember(name, { state: "Running" });
  else settled(name);
  return r;
}

const KNOWN_CLOUDINIT_WARNINGS = [/^Failed to set the hostname to /];
// cloud-init 結束碼：0 完成、1 嚴重錯誤、2 完成但有可恢復的錯誤。
// Fedora 每次都會回 2（開機初期設主機名稱時系統服務還沒起來，之後重試成功，2026-12-03 實測），
// 所以「status: done＋結束碼 2」視為完成，但把警告寫進建立紀錄，不默默略過。
// 用 sudo 執行：Fedora 上一般帳號讀不到 /run/cloud-init/cloud.cfg 時會直接 PermissionError（2026-12-03 SELinux 題實測）
// 優先直接 ssh（開機初期 sshd 可能重啟，連不上就重試）；沒有金鑰的情況才經過 Multipass。
export async function waitCloudInit(name, onLine) {
  check(name);
  try {
    const exec = async (cmd, timeoutMs) => {
      const end = Date.now() + timeoutMs;
      let authFails = 0;
      let noAddrSince = null;
      while (KEY && Date.now() < end) {
        const r = await sshRun(name, cmd, { onLine, timeoutMs: Math.max(5000, end - Date.now()) });
        if (!r.transport) return r;
        if (/Permission denied/i.test(r.stderr) && ++authFails >= 3) break; // 金鑰沒放進去：退回 Multipass
        // 一直找不到位址（這台主機查不到鄰居表等）：不要乾等 10 分鐘，30 秒就退回 Multipass
        if (r.noAddr) {
          noAddrSince ??= Date.now();
          if (Date.now() - noAddrSince > 30000) break;
        } else noAddrSince = null;
        await sleep(3000);
      }
      if (health.down) await waitService();
      booting.delete(name); // 要經過 Multipass 了：先解除「開機中」，否則 exec 會被擋
      return run(["exec", name, "--", ...cmd.split(" ")], { onLine, timeoutMs: Math.max(60000, end - Date.now()) });
    };
    const r = await exec("sudo cloud-init status --wait", 10 * 60 * 1000);
    if (r.code !== 2 || !/^status: done$/m.test(r.stdout)) return r;
    const detail = await exec("sudo cloud-init status --long", 60000);
    const warns = [...new Set((detail.stdout.match(/^\s+- .+$/gm) || []).map((l) => l.trim().replace(/^- /, "")))];
    // 只放行已知無害的警告（設主機名稱的重試）；其他可恢復錯誤（例如 runcmd 失敗）仍算初始設定失敗
    const unknown = warns.filter((w) => !KNOWN_CLOUDINIT_WARNINGS.some((re) => re.test(w)));
    if (!warns.length || unknown.length) return { ...r, stderr: `${r.stderr}${unknown.join("；") || "可恢復的錯誤（未列出）"}` };
    onLine?.(`初始設定完成（已知警告：${warns.join("；")}）`);
    return { ...r, code: 0, warnings: warns };
  } finally {
    settled(name);
  }
}

export async function remove(name) {
  check(name);
  booting.delete(name);
  const r = await run(["delete", "--purge", name], { timeoutMs: 120000, lane: "quick" });
  if (r.code === 0 || /does not exist/i.test(r.stderr)) {
    remember(name, null);
    ipCache.delete(name);
  }
  return r;
}

// 開機類：開機期間不讓 Multipass 碰這台的 ssh；確認可以直接 ssh 進去之後才解除
async function bootish(name, args, timeoutMs) {
  markBooting(name);
  try {
    const r = await run(args, { timeoutMs });
    if (r.code === 0) {
      remember(name, { state: "Running" });
      await waitSsh(name);
    }
    return r;
  } finally {
    settled(name);
  }
}
export async function start(name) {
  check(name);
  return bootish(name, ["start", name], 5 * 60 * 1000);
}

// multipass restart 會等到練習機可以操作才結束（2026-12-03 實測約 8 秒）
export async function restart(name) {
  check(name);
  return bootish(name, ["restart", name], 5 * 60 * 1000);
}

export async function stop(name) {
  check(name);
  const r = await run(["stop", name], { timeoutMs: 3 * 60 * 1000, lane: "quick" });
  if (r.code === 0) remember(name, { state: "Stopped" });
  return r;
}

// ---------- 主機資源 ----------
// 主機目前可用記憶體（MB），讀 /proc/meminfo 的 MemAvailable
export async function hostMemAvailableMb() {
  return (await hostMem())?.availMb ?? null;
}
/**
 * 主機記憶體概況：availMb（MemAvailable）、totalMb、swapFreeMb、
 * committedMb（Multipass 機器「分配了但還沒用到」的量：之後會慢慢長上去，開新機器前要先扣掉）、
 * psiSome／psiFull（最近 10 秒有多少比例時間在等記憶體，%；舊核心沒有就是 null）
 */
export async function hostMem() {
  const { readFile } = await import("node:fs/promises");
  let mi;
  try {
    mi = await readFile(`${PROC}/meminfo`, "utf8");
  } catch {
    return null;
  }
  const kb = (k) => {
    const m = mi.match(new RegExp(`${k}:\\s+(\\d+) kB`));
    return m ? Math.floor(Number(m[1]) / 1024) : null;
  };
  let psiSome = null, psiFull = null;
  try {
    const p = await readFile(`${PROC}/pressure/memory`, "utf8");
    psiSome = Number(p.match(/^some avg10=([\d.]+)/m)?.[1] ?? NaN);
    psiFull = Number(p.match(/^full avg10=([\d.]+)/m)?.[1] ?? NaN);
    if (!Number.isFinite(psiSome)) psiSome = null;
    if (!Number.isFinite(psiFull)) psiFull = null;
  } catch {
    /* 沒有 PSI */
  }
  const committedMb = vmMemory().reduce((a, v) => a + (v.allocMb && v.rssMb !== null ? Math.max(0, v.allocMb - v.rssMb) : 0), 0);
  return { availMb: kb("MemAvailable"), totalMb: kb("MemTotal"), swapFreeMb: kb("SwapFree"), committedMb, psiSome, psiFull };
}

// Multipass 存放練習機的硬碟可用空間（MB）。snap 版放在 /var/snap/multipass/common，找不到就看根目錄。
// 讀不到時回傳 null（呼叫端略過硬碟檢查，不擋學員）。
export function hostDiskAvailableMb() {
  return new Promise((resolve) => {
    const p = spawn("df", ["-Pk", "/var/snap/multipass/common", "/"], { env: { ...process.env, LC_ALL: "C" } });
    let out = "";
    p.stdout.on("data", (c) => (out += c));
    const timer = setTimeout(() => p.kill("SIGKILL"), 10000); // 網路磁碟卡住時不要讓建立一直等，逾時當成讀不到
    p.on("error", () => resolve(null));
    p.on("close", () => {
      clearTimeout(timer);
      const row = out.split("\n").slice(1).find((l) => l.trim()); // 第一個讀得到的路徑
      const kb = row ? Number(row.trim().split(/\s+/)[3]) : NaN;
      resolve(Number.isFinite(kb) ? Math.floor(kb / 1024) : null);
    });
  });
}

// ---------- 終端機 ----------
// 互動式終端機：用 util-linux 的 script 配一個 pty，避免引入原生模組。
// 有金鑰、找得到位址就直接 ssh（不經過 Multipass，它當掉時終端機照樣能用）；否則用 multipass shell。
export async function shell(name, cols, rows) {
  check(name);
  const c = Math.max(20, Math.min(400, cols | 0));
  const r = Math.max(5, Math.min(200, rows | 0));
  const ip = KEY ? await ipOf(name, { allowAsk: !anyBooting() }) : null;
  let inner = `exec multipass shell ${name}`;
  if (ip && (await sshRun(name, "true", { timeoutMs: 15000 })).code === 0)
    inner = `exec ssh -tt -i ${shq(KEY)} ${SSH_OPTS.join(" ")} ubuntu@${ip}`;
  // 退路 multipass shell 不經過隊伍：有機器在開機或服務中斷時不走它（會撞上開機中的那台），請使用者稍後重連
  else if (anyBooting() || health.down)
    inner = `printf '%s\\r\\n' ${shq("練習機正在開機或練習機服務恢復中，暫時連不上。請等 10～20 秒後重新整理頁面再連。")}; sleep 5; exit 1`;
  return spawn("script", ["-qfc", `stty cols ${c} rows ${r}; ${inner}`, "/dev/null"], {
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, TERM: "xterm-256color" },
  });
}

// 終端機改大小：找到 script 開的 pty（它的子程序的標準輸入），用 stty 改行列數；
// 核心會通知 ssh／multipass shell（SIGWINCH），它再轉告練習機。2026-12-03 在主機實測 80x24 → 132x40 有效。
// 這台主機的核心沒有 /proc/<pid>/task/<pid>/children，所以掃 /proc 找父程序是 script 的那一個。
export async function resizeShell(proc, cols, rows) {
  const c = Math.max(20, Math.min(400, cols | 0));
  const r = Math.max(5, Math.min(200, rows | 0));
  if (!proc.pid || proc.exitCode !== null || proc.signalCode !== null) return false; // 已結束：記住的 pts 可能已給別人用
  if (!proc._pty) {
    const { readdir, readFile, readlink } = await import("node:fs/promises");
    for (const d of await readdir("/proc").catch(() => [])) {
      if (!/^\d+$/.test(d)) continue;
      try {
        const st = await readFile(`/proc/${d}/stat`, "utf8");
        if (Number(st.slice(st.lastIndexOf(")") + 2).split(" ")[1]) !== proc.pid) continue;
        const tty = await readlink(`/proc/${d}/fd/0`);
        if (/^\/dev\/pts\/\d+$/.test(tty)) proc._pty = tty;
        break;
      } catch {
        /* 程序剛好結束，跳過 */
      }
    }
    if (!proc._pty) return false;
  }
  return new Promise((resolve) => {
    const p = spawn("stty", ["-F", proc._pty, "cols", String(c), "rows", String(r)], { stdio: "ignore" });
    p.on("error", () => resolve(false));
    p.on("close", (code) => resolve(code === 0));
  });
}

// 測試用：調整探測間隔、重設狀態
export function _reset({ probeMs } = {}) {
  if (probeMs) PROBE_MS = probeMs;
  known.vms.clear();
  known.at = 0;
  booting.clear();
  ipCache.clear();
  health.down = false;
  health.since = null;
  clearInterval(prober);
}
