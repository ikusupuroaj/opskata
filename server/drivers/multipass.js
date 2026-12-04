// 環境驅動：Multipass。之後要換成雲端 VM 或其他後端時，實作同樣的函式即可。
import { spawn } from "node:child_process";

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

// 匯出給 scripts/selftest-lab.js 用（它的測試機用 lptest- 開頭，不經過本檔的 lpvm- 名稱限制）
export function run(args, { input, timeoutMs = 15 * 60 * 1000, onLine } = {}) {
  return new Promise((resolve) => {
    const p = spawn("multipass", args, { stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let killer;
    const timer = setTimeout(() => {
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
          .filter((l) => l.length > 1) // 去掉 multipass 的轉圈圈字元
          .forEach(onLine);
    };
    p.stdout.on("data", (c) => feed(c, false));
    p.stderr.on("data", (c) => feed(c, true));
    p.on("close", (code) => {
      clearTimeout(timer);
      clearTimeout(killer);
      resolve({ code, stdout, stderr });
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

export async function info(name) {
  check(name);
  const r = await run(["info", name, "--format", "json"], { timeoutMs: 30000 });
  if (r.code !== 0) return null;
  try {
    return JSON.parse(r.stdout).info?.[name] ?? null;
  } catch {
    return null;
  }
}

// nics：額外網卡張數，接到 network（Multipass 網路名稱），不設 IP（mode=manual）
export function launchArgs(name, { image, cpus, memory, disk, userData, nics = 0, network }) {
  const args = ["launch", image, "--name", name, "--cpus", String(cpus), "--memory", memory, "--disk", disk];
  if (userData) args.push("--cloud-init", "-"); // 內容從標準輸入送（見 launch）
  for (let i = 0; i < nics; i++) args.push("--network", `name=${network},mode=manual`);
  return args;
}

export async function launch(name, opts, onLine) {
  check(name);
  return run(launchArgs(name, opts), { onLine, input: opts.userData || undefined });
}

const KNOWN_CLOUDINIT_WARNINGS = [/^Failed to set the hostname to /];
// cloud-init 結束碼：0 完成、1 嚴重錯誤、2 完成但有可恢復的錯誤。
// Fedora 每次都會回 2（開機初期設主機名稱時系統服務還沒起來，之後重試成功，2026-12-03 實測），
// 所以「status: done＋結束碼 2」視為完成，但把警告寫進建立紀錄，不默默略過。
// 用 sudo 執行：Fedora 上一般帳號讀不到 /run/cloud-init/cloud.cfg 時會直接 PermissionError（2026-12-03 SELinux 題實測）
export async function waitCloudInit(name, onLine) {
  check(name);
  const r = await run(["exec", name, "--", "sudo", "cloud-init", "status", "--wait"], { onLine, timeoutMs: 10 * 60 * 1000 });
  if (r.code !== 2 || !/^status: done$/m.test(r.stdout)) return r;
  const detail = await run(["exec", name, "--", "sudo", "cloud-init", "status", "--long"], { timeoutMs: 60000 });
  const warns = [...new Set((detail.stdout.match(/^\s+- .+$/gm) || []).map((l) => l.trim().replace(/^- /, "")))];
  // 只放行已知無害的警告（設主機名稱的重試）；其他可恢復錯誤（例如 runcmd 失敗）仍算初始設定失敗
  const unknown = warns.filter((w) => !KNOWN_CLOUDINIT_WARNINGS.some((re) => re.test(w)));
  if (!warns.length || unknown.length) return { ...r, stderr: `${r.stderr}${unknown.join("；") || "可恢復的錯誤（未列出）"}` };
  onLine?.(`初始設定完成（已知警告：${warns.join("；")}）`);
  return { ...r, code: 0, warnings: warns };
}

// 以 root 執行一段腳本。腳本先存成練習機裡的暫存檔再執行、執行完刪除（不留在練習機裡）；
// 不直接用 bash -s，因為腳本裡會讀標準輸入的指令（ssh、read…）會把還沒執行的腳本內容吃掉（2026-12-03 實測）。
export const EXEC_WRAPPER = 'f=$(mktemp) || exit 97; trap \'rm -f "$f"\' EXIT; cat > "$f"; bash "$f" < /dev/null';
export async function execScript(name, script, { timeoutMs = 60000 } = {}) {
  check(name);
  return run(["exec", name, "--", "sudo", "bash", "-c", EXEC_WRAPPER], { input: script, timeoutMs });
}

export async function remove(name) {
  check(name);
  return run(["delete", "--purge", name], { timeoutMs: 120000 });
}

export async function start(name) {
  check(name);
  return run(["start", name], { timeoutMs: 5 * 60 * 1000 });
}

// multipass restart 會等到練習機可以操作才結束（2026-12-03 實測約 8 秒）
export async function restart(name) {
  check(name);
  return run(["restart", name], { timeoutMs: 5 * 60 * 1000 });
}

export async function stop(name) {
  check(name);
  return run(["stop", name], { timeoutMs: 3 * 60 * 1000 });
}

// 列出本專案的 VM（名稱以 lpvm- 開頭）：[{ name, state }]
export async function listLabVms() {
  const r = await run(["list", "--format", "json"], { timeoutMs: 30000 });
  if (r.code !== 0) return null; // 讀不到時回傳 null，呼叫端不可當成「沒有 VM」
  try {
    return (JSON.parse(r.stdout).list || []).filter((v) => NAME_RE.test(v.name)).map((v) => ({ name: v.name, state: v.state }));
  } catch {
    return null;
  }
}

// 主機目前可用記憶體（MB），讀 /proc/meminfo 的 MemAvailable
export async function hostMemAvailableMb() {
  const { readFile } = await import("node:fs/promises");
  const m = (await readFile("/proc/meminfo", "utf8")).match(/MemAvailable:\s+(\d+) kB/);
  return m ? Math.floor(Number(m[1]) / 1024) : null;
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

// 互動式終端機：用 util-linux 的 script 配一個 pty，避免引入原生模組。
export function shell(name, cols, rows) {
  check(name);
  const c = Math.max(20, Math.min(400, cols | 0));
  const r = Math.max(5, Math.min(200, rows | 0));
  return spawn("script", ["-qfc", `stty cols ${c} rows ${r}; exec multipass shell ${name}`, "/dev/null"], {
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, TERM: "xterm-256color" },
  });
}

// 終端機改大小：找到 script 開的 pty（它的子程序的標準輸入），用 stty 改行列數；
// 核心會通知 multipass shell（SIGWINCH），它再轉告練習機。2026-12-03 在主機實測 80x24 → 132x40 有效。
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
