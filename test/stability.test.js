// 穩定性（段 7c）：Multipass 中斷時建立自動重來、記憶體以「已分配量」記帳、壓力大時關閒置練習機；
// 模擬考試：服務中斷暫停計時、批改進不去先待批改（不判 0 分）、記憶體不夠不開考、練習機消失自動補回。
// 驅動本身：cloud-init 加金鑰、從 /proc 讀練習機記憶體與主機記憶體壓力。
import { test } from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import fs from "node:fs/promises";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createApp, ownerOfToken, SECURITY } from "../server/app.js";
import { LabManager } from "../server/lifecycle.js";
import { _timing } from "../server/exam.js";
import * as mp from "../server/drivers/multipass.js";
import { makeFakeDriver } from "./fake-driver.js";
import { waitFor, sleep, session } from "./helpers.js";

_timing({ TICK_MS: 30, RETRY_MS: 30, GRADE_WAIT_MS: 20, GRADE_RETRY_MS: 400 });
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const A = "a".repeat(32);
const policy = { idleMin: 30, maxRunMin: 120, deleteAfterStopMin: 480, leaveGraceSec: 600, restartGraceSec: 0, memReserveMb: 1000, sweepSec: 3600, watchSec: 3600 };
const POOL = ["lfcs-dev-git", "lfcs-net-proxy", "lfcs-storage-lvm", "lfcs-users-acl", "lfcs-ops-packages", "lfcs-ops-schedule", "lfcs-net-timesync"];

// 假驅動加上「Multipass 中斷」：down=true 時所有動作回 socket 錯誤，waitService 等到 down 變回 false
function withService(d) {
  d.svc = { down: false, since: null };
  d.recover = new Set();
  d.serviceHealth = () => ({ ...d.svc });
  d.onRecover = (cb) => (d.recover.add(cb), () => d.recover.delete(cb));
  d.waitService = async (ms = 5000) => {
    await waitFor(() => !d.svc.down, { timeoutMs: ms }).catch(() => {});
    return !d.svc.down;
  };
  d.setDown = (down) => {
    d.svc = { down, since: down ? Date.now() : null };
    if (!down) for (const cb of d.recover) cb();
  };
  return d;
}

const isBase = (name) => name.endsWith("-exam-base-base");
function examDriver() {
  const d = withService(makeFakeDriver());
  d.memMb = 20000;
  d.onExec = (name, script) => {
    if (d.svc.down || d.execDown) return { code: -1, stdout: "", stderr: "找不到練習機位址", transport: true };
    if (isBase(name)) return { code: 0, stdout: script.includes("PUBKEY") ? "PUBKEY ssh-ed25519 AAAAtest base\n" : "", stderr: "" };
    if (script.includes("# exam-hosts")) return { code: 0, stdout: "", stderr: "" };
    const labId = name.match(/^lpvm-[0-9a-f]{8}-(.+)-[^-]+$/)[1];
    const steps = JSON.parse(readFileSync(path.join(ROOT, "labs", labId, "lab.json"), "utf8")).steps;
    return { code: 0, stdout: steps.map((s) => `PASS ${s.id} ok`).join("\n") + "\n", stderr: "" };
  };
  return d;
}
async function bootExam(driver, tmp) {
  tmp ??= await fs.mkdtemp(path.join(os.tmpdir(), "lp-stab-"));
  const app = createApp({ root: ROOT, driver, stateFile: path.join(tmp, "sessions.json"), policy, security: { ...SECURITY, ratePerMin: 1000, maxPerUser: 0, maxPerIp: 0 }, exam: { enabled: true } });
  const realList = app.exams.listLabs;
  app.exams.listLabs = async () => (await realList()).filter((l) => POOL.includes(l.id));
  const { port } = await app.start({ port: 0, host: "127.0.0.1", sweep: false });
  const base = `http://127.0.0.1:${port}`;
  const call = async (p, method = "GET") => {
    const r = await fetch(base + p, { method, headers: { cookie: `lp_uid=${A}`, origin: base } });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  };
  const ex = () => app.exams.exams.get(ownerOfToken(A));
  const settle = () =>
    waitFor(async () => {
      await app.exams.jobs.get(ownerOfToken(A))?.chain;
      return app.mgr.busy.size === 0 && app.mgr.reserved.size === 0 && app.exams.waiting === 0 && !app.exams.jobs.get(ownerOfToken(A))?.pending;
    }, { timeoutMs: 5000 });
  return { app, driver, call, ex, settle, tmp };
}

// ---------- 驅動 ----------
test("驅動：cloud-init 加上 opskata 公鑰（沒有、有、題目自己有清單三種）", () => {
  const pub = "ssh-ed25519 AAAAkey opskata";
  assert.equal(mp.withOpskataKey(null, pub), `#cloud-config\nssh_authorized_keys:\n  - ${pub}\n`);
  const a = mp.withOpskataKey("#cloud-config\nhostname: node01\n", pub);
  assert.match(a, /hostname: node01\n# 由 opskata 後端補上.*\nssh_authorized_keys:\n  - ssh-ed25519 AAAAkey opskata\n$/);
  const b = mp.withOpskataKey("#cloud-config\nssh_authorized_keys:\n  - ssh-rsa OTHER\n", pub);
  assert.equal(b, `#cloud-config\nssh_authorized_keys:\n  - ${pub}\n  - ssh-rsa OTHER\n`);
  assert.equal(mp.withOpskataKey("#cloud-config\n", null), "#cloud-config\n", "沒有金鑰時原樣");
});

test("驅動：從 /proc 讀練習機的分配量與實際用量、主機記憶體壓力", async () => {
  const proc = await fs.mkdtemp(path.join(os.tmpdir(), "lp-proc-"));
  const mk = async (pid, cmd, rssKb) => {
    await fs.mkdir(path.join(proc, String(pid)));
    await fs.writeFile(path.join(proc, String(pid), "cmdline"), cmd.join("\0") + "\0");
    await fs.writeFile(path.join(proc, String(pid), "status"), `Name:\tqemu\nVmRSS:\t${rssKb} kB\n`);
  };
  await mk(101, ["/snap/multipass/1/bin/qemu-system-x86_64", "-nic", "tap,model=virtio-net-pci,mac=52:54:00:AA:bb:01", "-drive", "file=/var/snap/multipass/common/data/multipassd/vault/instances/lpvm-x-node01/img,if=none", "-m", "1024M"], 300 * 1024);
  await mk(102, ["/snap/multipass/1/bin/qemu-system-x86_64", "-drive", "file=/x/vault/instances/other/img", "-m", "2G"], 2048 * 1024);
  await mk(103, ["/usr/bin/bash", "-c", "echo /vault/instances/lpvm-y/"], 10);
  await fs.writeFile(path.join(proc, "meminfo"), "MemTotal:       16000000 kB\nMemAvailable:    8192000 kB\nSwapFree:        1024000 kB\n");
  await fs.mkdir(path.join(proc, "pressure"));
  await fs.writeFile(path.join(proc, "pressure", "memory"), "some avg10=12.50 avg60=1.00 avg300=0.10 total=1\nfull avg10=3.25 avg60=0.00 avg300=0.00 total=1\n");
  mp._setProcRoot(proc);
  try {
    const vms = mp.vmMemory().sort((a, b) => a.name.localeCompare(b.name));
    assert.deepEqual(vms, [
      { name: "lpvm-x-node01", allocMb: 1024, rssMb: 300 },
      { name: "other", allocMb: 2048, rssMb: 2048 },
    ]);
    const m = await mp.hostMem();
    assert.equal(m.availMb, 8000);
    assert.equal(m.committedMb, 724, "還會再長：1024-300＋0");
    assert.equal(m.psiSome, 12.5);
    assert.equal(m.psiFull, 3.25);
  } finally {
    mp._setProcRoot("/proc");
  }
});

// ---------- 練習機生命週期 ----------
async function makeMgr(d) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "lp-stab-"));
  const lab = JSON.parse(readFileSync(path.join(ROOT, "labs", "lfcs-dev-git", "lab.json"), "utf8"));
  const load = async () => ({ ...lab, id: "lfcs-dev-git", key: "k1", dir: path.join(ROOT, "labs", "lfcs-dev-git"), vms: lab.vms.map((v) => ({ ...v, vmName: `lpvm-k1-${v.name}` })) });
  const mgr = new LabManager(path.join(tmp, "s.json"), load, d, policy);
  return { mgr, lab: await load() };
}

test("建立途中 Multipass 當掉：等它恢復後自動重建，不顯示失敗", async () => {
  const d = withService(makeFakeDriver());
  let launches = 0;
  const launch = d.launch;
  d.launch = async (name, opts) => {
    if (++launches === 1) {
      d.setDown(true);
      setTimeout(() => d.setDown(false), 50);
      return { code: 1, stdout: "", stderr: "launch failed: cannot connect to the multipass socket", serviceDown: true };
    }
    return launch(name, opts);
  };
  const { mgr, lab } = await makeMgr(d);
  const states = [];
  mgr.liveOf("k1").listeners.add({ write: (m) => states.push(JSON.parse(m.slice(6)).state) });
  await mgr.create(lab);
  await waitFor(() => mgr.liveOf("k1").state === "ready", { timeoutMs: 3000 });
  assert.equal(launches, 2);
  assert.ok(!states.includes("error"), "過程中沒有顯示失敗");
  assert.ok(mgr.liveOf("k1").log.some((l) => /暫時中斷/.test(l)));
  mgr.stop();
});

test("Multipass 一直沒恢復：顯示服務中斷的處理方式（個人模式不叫人找講師）", async () => {
  const d = withService(makeFakeDriver());
  d.waitService = async () => false;
  d.launch = async () => {
    d.setDown(true);
    return { code: 1, stdout: "", stderr: "launch failed: cannot connect to the multipass socket" };
  };
  const { mgr, lab } = await makeMgr(d);
  await mgr.create(lab);
  await waitFor(() => mgr.liveOf("k1").state === "error");
  const snap = mgr.snapshot("k1");
  assert.match(snap.error, /Multipass.*sudo snap restart multipass/);
  assert.ok(!/講師/.test(snap.error));
  assert.equal(snap.service.down, true);
  mgr.stop();
});

test("記憶體記帳：開著的練習機還會再長的量要先扣掉", async () => {
  const d = withService(makeFakeDriver());
  // 可用 3000，但開著的練習機還會再長 1500：實際只剩 1500，開不了 1G（要保留 1000）
  d.hostMem = async () => ({ availMb: 3000, committedMb: 1500, psiSome: 0, psiFull: 0 });
  const { mgr, lab } = await makeMgr(d);
  const r = await mgr.create(lab);
  assert.equal(r.ok, false);
  assert.match(r.error, /主機記憶體不足.*已扣掉開著的練習機還會再用到的量/);
  d.hostMem = async () => ({ availMb: 3000, committedMb: 0, psiSome: 0, psiFull: 0 });
  assert.equal((await mgr.create(lab)).ok, true);
  await waitFor(() => mgr.liveOf("k1").state === "ready");
  mgr.stop();
});

test("記憶體壓力：吃緊時標記（模擬考試停止預建）；嚴重時關掉閒置最久的一般練習，模擬考試的不動", async () => {
  const d = withService(makeFakeDriver([{ name: "lpvm-a-n" }, { name: "lpvm-b-n" }, { name: "lpvm-c-n" }]));
  const { mgr } = await makeMgr(d);
  const t = Date.now();
  mgr.sessions = { a: session(["lpvm-a-n"], { lastActivity: t - 5000 }), b: session(["lpvm-b-n"], { lastActivity: t - 9000 }), c: session(["lpvm-c-n"], { lastActivity: t - 20000 }) };
  mgr.keep = (id) => id === "c"; // c 是模擬考試的
  d.hostMem = async () => ({ availMb: 5000, committedMb: 4500, psiSome: 0, psiFull: 0 });
  await mgr.watchResources();
  assert.equal(mgr.pressure, "tight");
  assert.ok(!d.calls.some((c) => c.startsWith("stop")), "吃緊時只停止預建，不關機");
  d.hostMem = async () => ({ availMb: 200, committedMb: 0, psiSome: 40, psiFull: 20 });
  await mgr.watchResources();
  assert.equal(mgr.pressure, "critical");
  assert.deepEqual(d.calls.filter((c) => c.startsWith("stop")), ["stop lpvm-b-n"], "關閒置最久的一般練習 b，不關模擬考試的 c");
  assert.match(mgr.sessions.b.note, /記憶體嚴重不足/);
  mgr.stop();
});

test("盤點：驅動給的是記住的狀態（開機中）時，不刪孤兒、不判定被手動刪除", async () => {
  const d = withService(makeFakeDriver([{ name: "lpvm-orphan-x" }]));
  const { mgr } = await makeMgr(d);
  mgr.sessions = { gone: session(["lpvm-gone-x"]) };
  d.listLabVms = async () => Object.assign([{ name: "lpvm-orphan-x", state: "Running" }], { stale: true });
  await mgr.sweep();
  assert.ok(!d.calls.some((c) => c.startsWith("remove")));
  assert.ok(mgr.sessions.gone, "紀錄還在");
  mgr.stop();
});

// ---------- 模擬考試 ----------
test("模擬考試：Multipass 中斷期間暫停計時，恢復後接著算，截止時間往後延", async () => {
  const env = await bootExam(examDriver());
  try {
    assert.equal((await env.call("/api/exam?kind=short", "POST")).status, 200);
    await env.settle();
    const before = env.app.exams.deadline(env.ex());
    env.driver.setDown(true);
    await waitFor(() => env.ex().pausedSince);
    const v = (await env.call("/api/exam")).body.exam;
    assert.match(v.paused.reason, /暫時中斷/);
    await sleep(150);
    env.driver.setDown(false);
    await waitFor(() => !env.ex().pausedSince);
    assert.ok(env.ex().pausedMs >= 150);
    assert.ok(env.app.exams.deadline(env.ex()) >= before + 150, "截止時間往後延");
  } finally {
    await env.app.close();
  }
});

test("模擬考試：服務中斷時不能開考", async () => {
  const d = examDriver();
  const env = await bootExam(d);
  try {
    d.setDown(true);
    const r = await env.call("/api/exam?kind=short", "POST");
    assert.equal(r.status, 503);
    assert.match(r.body.error, /暫時中斷/);
  } finally {
    await env.app.close();
  }
});

test("模擬考試：主機記憶體連 base＋最小一題都放不下就不開考，並說明差多少", async () => {
  const d = examDriver();
  d.hostMem = async () => ({ availMb: 2000, committedMb: 0, psiSome: 0, psiFull: 0 });
  const env = await bootExam(d);
  try {
    const r = await env.call("/api/exam?kind=short", "POST");
    assert.equal(r.status, 507);
    assert.match(r.body.error, /至少要 2536 MB/);
  } finally {
    await env.app.close();
  }
});

test("模擬考試：交卷時進不去練習機先標待批改，恢復後重批拿到分數（不判 0 分）", async () => {
  const d = examDriver();
  const env = await bootExam(d);
  try {
    await env.call("/api/exam?kind=short", "POST");
    await env.settle();
    d.execDown = true; // 練習機進不去（例如服務中斷、練習機太慢）
    await env.call("/api/exam/submit", "POST");
    await waitFor(() => env.ex().questions[0].pendingGrade);
    const v = (await env.call("/api/exam")).body.exam;
    assert.equal(v.questions[0].pending, true);
    d.execDown = false;
    await waitFor(() => env.ex().state === "finished", { timeoutMs: 3000 });
    const q = env.ex().questions[0];
    assert.equal(q.result.passed, q.result.total, "重批後滿分");
    assert.ok(!q.pendingGrade);
  } finally {
    await env.app.close();
  }
});

test("模擬考試：一直進不去才以 0 分計並註明", async () => {
  const d = examDriver();
  const env = await bootExam(d);
  try {
    await env.call("/api/exam?kind=short", "POST");
    await env.settle();
    d.execDown = true;
    await env.call("/api/exam/submit", "POST");
    await waitFor(() => env.ex().state === "finished", { timeoutMs: 3000 });
    assert.match(env.ex().questions[0].result.note, /批改一直失敗/);
  } finally {
    await env.app.close();
  }
});

test("模擬考試：作答中的練習機意外消失，自動補回並提醒重做，補回期間暫停計時", async () => {
  const d = examDriver();
  const env = await bootExam(d);
  try {
    await env.call("/api/exam?kind=short", "POST");
    await env.settle();
    const q0 = env.ex().questions[0];
    const old = env.app.mgr.sessions[q0.key];
    d.vms.delete(old.vms[0]); // 練習機不見了（例如被系統強制結束後清掉）
    d.launchDelayMs = 200;
    const launch = d.launch;
    d.launch = async (...a) => (await sleep(d.launchDelayMs), launch(...a));
    await env.app.mgr.sweep(); // 盤點發現機器全不見 → 紀錄刪掉
    // 只看「舊紀錄不在了」：刪掉後要存檔，存檔慢時考試的背景排程可能已經補上一筆新的
    assert.notEqual(env.app.mgr.sessions[q0.key], old, "盤點後，不見的練習機紀錄還在");
    await env.call("/api/exam"); // 頁面輪詢 → 同步 → 補回
    await waitFor(() => env.ex().questions[0].lost || env.ex().questions[0].notice);
    await waitFor(() => env.ex().pausedSince || env.ex().pausedMs > 0, { timeoutMs: 2000 });
    await waitFor(() => env.ex().questions[0].attached, { timeoutMs: 4000 });
    await waitFor(() => !env.ex().pausedSince, { timeoutMs: 2000 });
    const v = (await env.call("/api/exam")).body.exam;
    assert.match(v.questions[0].notice, /意外消失.*請重做/);
    assert.ok(env.ex().pausedMs > 0);
    env.app.exams.goto(ownerOfToken(A), 1);
    assert.equal(env.ex().questions[0].notice, null, "換題後收起已補回提示");
  } finally {
    await env.app.close();
  }
});

test("記憶體記帳：建立中的練習已經開出來的機器，不重複扣預留量", async () => {
  const d = withService(makeFakeDriver());
  const { mgr } = await makeMgr(d);
  mgr.reserved.set("x", { memMb: 1024, diskMb: 0, vms: ["lpvm-x-a"] });
  d.vmMemory = () => [];
  assert.equal(mgr.heldMemMb(), 1024, "還沒開出來：整份預留");
  d.vmMemory = () => [{ name: "lpvm-x-a", allocMb: 1024, rssMb: 300 }];
  assert.equal(mgr.heldMemMb(), 0, "開出來了：已算在可用量與還會再長的量裡");
  mgr.stop();
});

test("建立失敗：解除驅動的「開機中」標記，盤點不會停擺", async () => {
  const d = withService(makeFakeDriver());
  const settled = [];
  d.settle = (n) => settled.push(n);
  d.launch = async () => ({ code: 1, stdout: "", stderr: "launch failed: image error" });
  const { mgr, lab } = await makeMgr(d);
  await mgr.create(lab);
  await waitFor(() => mgr.liveOf("k1").state === "error");
  assert.deepEqual(settled, lab.vms.map((v) => v.vmName));
  mgr.stop();
});

test("模擬考試：後端停擺重啟，停擺那段補回考試時間", async () => {
  _timing({ HEARTBEAT_MS: 100 });
  const d = examDriver();
  let env = await bootExam(d);
  const tmp = env.tmp;
  let before;
  try {
    await env.call("/api/exam?kind=short", "POST");
    await env.settle();
    await sleep(250); // 至少存過一次檔
    before = env.app.exams.deadline(env.ex());
  } finally {
    await env.app.close();
  }
  const file = path.join(tmp, "exams.json");
  const data = JSON.parse(await fs.readFile(file, "utf8"));
  data.__savedAt -= 10 * 60000; // 假裝後端停了 10 分鐘
  await fs.writeFile(file, JSON.stringify(data));
  env = await bootExam(d, tmp);
  try {
    assert.ok(env.app.exams.deadline(env.ex()) >= before + 10 * 60000 - 1000, "截止時間補回 10 分鐘");
  } finally {
    await env.app.close();
    _timing({ HEARTBEAT_MS: 30000 });
  }
});

test("模擬考試：批改期間服務一直中斷，等待上限不算中斷時間，恢復後照常批改（不判 0 分）", async () => {
  const d = examDriver();
  d.waitService = async () => !d.svc.down; // 不等：讓批改回合一直空轉
  const env = await bootExam(d);
  try {
    await env.call("/api/exam?kind=short", "POST");
    await env.settle();
    d.setDown(true);
    await env.call("/api/exam/submit", "POST").catch(() => {});
    env.app.exams.submit(ownerOfToken(A), "交卷");
    await sleep(700); // 超過測試用的等待上限 200ms
    assert.notEqual(env.ex().state, "finished", "中斷期間不定案");
    d.setDown(false);
    await waitFor(() => env.ex().state === "finished", { timeoutMs: 4000 });
    const q = env.ex().questions[0];
    assert.equal(q.result.passed, q.result.total);
  } finally {
    await env.app.close();
  }
});

test("建立中途失敗：機器開著也標成不完整，不當成可用", async () => {
  const d = withService(makeFakeDriver());
  const { mgr, lab } = await makeMgr(d);
  const wci = d.waitCloudInit;
  d.waitCloudInit = async () => ({ code: 1, stdout: "", stderr: "準備失敗" });
  await mgr.create(lab);
  await waitFor(() => mgr.liveOf("k1").state === "error");
  assert.equal(mgr.sessions.k1.incomplete, true);
  assert.equal(await mgr.refresh("k1"), "error", "機器開著也不算可用");
  d.waitCloudInit = wci;
  await mgr.create(lab);
  await waitFor(() => mgr.liveOf("k1").state === "ready");
  assert.ok(!mgr.sessions.k1.incomplete);
  mgr.stop();
});

test("模擬考試：題目建立中途失敗，自動重建一次就好，不用考生按", async () => {
  const d = examDriver();
  let fails = 0;
  const wci = d.waitCloudInit;
  d.waitCloudInit = async (name, ...a) => (!isBase(name) && fails++ === 0 ? { code: 1, stdout: "", stderr: "準備失敗" } : wci(name, ...a));
  const env = await bootExam(d);
  try {
    await env.call("/api/exam?kind=short", "POST");
    await waitFor(() => env.ex().questions[0].attached, { timeoutMs: 5000 });
    assert.equal(env.ex().questions[0].autoRebuilds, 1);
    assert.ok(!env.ex().questions[0].notice, "不是意外消失，不提示重做");
  } finally {
    await env.app.close();
  }
});

test("模擬考試：目前這題沒接上 base（恢復時那次同步沒接成），不用等考生切題就自己再接", async () => {
  const d = examDriver();
  const env = await bootExam(d);
  try {
    await env.call("/api/exam?kind=short", "POST");
    await env.settle();
    assert.ok(env.ex().questions[0].attached);
    env.ex().questions[0].attached = false; // 例如恢復通知那一刻練習機還在開機，沒接成
    env.ex().lastRetry = 0;
    await waitFor(() => env.ex().questions[0].attached, { timeoutMs: 3000 }); // 沒有任何頁面輪詢
  } finally {
    await env.app.close();
  }
});

test("Multipass 恢復時練習機還在開機（Starting）：之後自動變回可用，不停在處理中", async () => {
  const d = withService(makeFakeDriver());
  const { mgr, lab } = await makeMgr(d);
  mgr.policy = { ...mgr.policy, recoverRetrySec: 0.05 };
  await mgr.create(lab);
  await waitFor(() => mgr.liveOf("k1").state === "ready");
  const vm = mgr.sessions.k1.vms[0];
  d.setDown(true);
  d.vms.set(vm, "Starting"); // 崩潰後 Multipass 自己把機器開回來中
  d.setDown(false);
  await waitFor(() => mgr.liveOf("k1").state === "busy");
  d.vms.set(vm, "Running");
  await waitFor(() => mgr.liveOf("k1").state === "ready", { timeoutMs: 2000 }); // 沒有頁面輪詢也會更新
  mgr.stop();
});

test("驅動：multipass 指令任何時候只有一個在跑；關機、刪除插隊到最前面", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "lp-fakemp-"));
  const log = path.join(dir, "log");
  // 假的 multipass：記下開始、結束，每個指令跑 0.15 秒
  await fs.writeFile(path.join(dir, "multipass"), `#!/bin/sh\necho "start $1" >> '${log}'\nsleep 0.15\necho "end $1" >> '${log}'\n`, { mode: 0o755 });
  const oldPath = process.env.PATH;
  process.env.PATH = `${dir}:${oldPath}`;
  try {
    mp._reset();
    const first = mp.run(["list"]); // 先跑起來
    await sleep(30);
    const rest = [mp.run(["info"]), mp.run(["version"]), mp.run(["stop"], { lane: "quick" }), mp.run(["delete"], { lane: "quick" })];
    await Promise.all([first, ...rest]);
    const lines = (await fs.readFile(log, "utf8")).trim().split("\n");
    let running = 0, max = 0;
    for (const l of lines) {
      running += l.startsWith("start") ? 1 : -1;
      max = Math.max(max, running);
    }
    assert.equal(max, 1, "同時最多一個");
    const order = lines.filter((l) => l.startsWith("start")).map((l) => l.split(" ")[1]);
    assert.deepEqual(order, ["list", "stop", "delete", "info", "version"], "關機、刪除插隊（先來先做），但等目前那個做完");
  } finally {
    process.env.PATH = oldPath;
    mp._reset();
  }
});
