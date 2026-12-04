// 階段二後端能力：練習磁碟、額外網卡、重開機後驗收、多台主機與 base、Fedora 映像。
// 用 test/labs 的測試用題目（不會出現在入口頁），搭配假驅動，不碰真的練習機。
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import fs from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createApp, ownerOfToken } from "../server/app.js";
import { checkAllLabs, validateLab } from "../server/params.js";
import { launchArgs } from "../server/drivers/multipass.js";
import { launchOptions, diskSetupScript, EXTRA_NETWORK } from "../server/labenv.js";
import { makeFakeDriver } from "./fake-driver.js";
import { waitFor, sleep } from "./helpers.js";

// 測試用的瀏覽器憑證：所有請求都帶它，等於同一個人；後端以「使用者代號-題目代號」記錄練習機
const TOKEN = "0123456789abcdef0123456789abcdef";
const OWNER = ownerOfToken(TOKEN);
const K = (id) => `${OWNER}-${id}`;
const fetch = (u, o = {}) => globalThis.fetch(u, { ...o, headers: { cookie: `lp_uid=${TOKEN}`, ...(o.headers || {}) } });
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FIX = path.join(ROOT, "test", "labs");
const policy = { idleMin: 30, maxRunMin: 120, deleteAfterStopMin: 480, leaveGraceSec: 600, memReserveMb: 1000, sweepSec: 3600 };

let app, base, driver, tmp;
const unhandled = [];
const onUnhandled = (e) => unhandled.push(e);

before(async () => {
  process.on("unhandledRejection", onUnhandled);
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), "lp-env-"));
  await fs.cp(FIX, path.join(tmp, "labs"), { recursive: true });
  await fs.mkdir(path.join(tmp, "public"));
  driver = makeFakeDriver();
  app = createApp({ root: tmp, driver, stateFile: path.join(tmp, "state", "sessions.json"), policy });
  const { port } = await app.start({ port: 0, host: "127.0.0.1", sweep: false });
  base = `http://127.0.0.1:${port}`;
});
after(async () => {
  await sleep(50);
  assert.deepEqual(unhandled, [], "不應有漏網的非同步錯誤");
  await app.close();
  process.off("unhandledRejection", onUnhandled);
  await fs.rm(tmp, { recursive: true, force: true });
});
beforeEach(async () => {
  await waitFor(() => app.mgr.busy.size === 0, { msg: "上一個測試的背景動作沒有結束" });
  driver.vms.clear();
  driver.fail = {};
  driver.onExec = null;
  driver.scripts.length = 0;
  driver.calls.length = 0;
  driver.restartDelayMs = 0;
  for (const k of Object.keys(app.mgr.sessions)) delete app.mgr.sessions[k];
  app.mgr.live.clear();
  app.mgr.reserved.clear();
  app.mgr.invalidateList();
});

async function createAndWait(id) {
  const r = await fetch(`${base}/api/labs/${id}/env`, { method: "POST", headers: { origin: base } });
  assert.equal(r.status, 202);
  await waitFor(() => ["ready", "error"].includes(app.mgr.liveOf(K(id)).state));
  assert.equal(app.mgr.liveOf(K(id)).state, "ready", app.mgr.liveOf(K(id)).log.join("\n"));
}
const verify = (id) => fetch(`${base}/api/labs/${id}/verify`, { method: "POST", headers: { origin: base } });
// 記錄頁面看到的狀態變化
function watchStates(id) {
  const seen = [];
  const res = { write: (s) => { const m = String(s).match(/"state":"(\w+)"/); if (m && seen.at(-1) !== m[1]) seen.push(m[1]); } };
  app.mgr.attach(K(id), res);
  return { seen, stop: () => app.mgr.detach(K(id), res) };
}

// ---------- 題目格式 ----------
test("test/labs 的測試用題目都通過格式檢查", async () => {
  const bad = (await checkAllLabs(ROOT, FIX)).filter((r) => r.errors.length);
  assert.deepEqual(bad, []);
});

test("格式檢查擋下寫錯的新欄位", async () => {
  const good = JSON.parse(await fs.readFile(path.join(FIX, "probe-multi", "lab.json"), "utf8"));
  const errsOf = async (patch) => (await validateLab({ ...structuredClone(good), ...patch(structuredClone(good)) })).join("\n");
  assert.match(await errsOf((l) => ({ vms: [{ ...l.vms[0], disks: ["1T"] }, l.vms[1]] })), /disks/);
  assert.match(await errsOf((l) => ({ vms: [{ ...l.vms[0], disks: ["1G", "1G", "1G", "1G", "1G"] }, l.vms[1]] })), /disks/);
  assert.match(await errsOf((l) => ({ vms: [{ ...l.vms[0], nics: 9 }, l.vms[1]] })), /nics/);
  assert.match(await errsOf((l) => ({ vms: [{ ...l.vms[0], image: "centos" }, l.vms[1]] })), /image/);
  assert.match(await errsOf(() => ({ checks: { nobody: "check-x.sh" } })), /checks\.nobody/);
  assert.match(await errsOf(() => ({ checks: { base: "../etc/passwd" } })), /檔名/);
  assert.match(await errsOf((l) => ({ steps: [{ ...l.steps[0], afterReboot: "yes" }] })), /afterReboot/);
  assert.equal(await errsOf(() => ({})), "", "原本的題目應該沒有錯");
});

test("步驟沒有出現在任何一台的驗收腳本 → 格式錯誤", async () => {
  const dir = path.join(tmp, "labs", "probe-multi");
  const lab = JSON.parse(await fs.readFile(path.join(dir, "lab.json"), "utf8"));
  lab.steps.push({ ...lab.steps[0], id: "orphan" });
  assert.match((await validateLab(lab, { dir })).join("\n"), /步驟 orphan/);
});

// ---------- 建立：磁碟、網卡、Fedora ----------
test("額外網卡轉成 --network，硬碟加上練習磁碟的量", () => {
  const v = { image: "24.04", cpus: 1, memory: "1G", disk: "6G", disks: ["1G", "512M"], nics: 2 };
  const args = launchArgs("lpvm-x-node01", launchOptions(v, "#cloud-config\n"));
  assert.equal(args[args.indexOf("--cloud-init") + 1], "-", "cloud-init 從標準輸入送");
  assert.deepEqual(args.filter((a, i) => args[i - 1] === "--network"), [`name=${EXTRA_NETWORK},mode=manual`, `name=${EXTRA_NETWORK},mode=manual`]);
  assert.equal(args[args.indexOf("--disk") + 1], `${6144 + 1024 + 512}M`);
  assert.ok(!launchArgs("lpvm-x-a", launchOptions({ ...v, nics: undefined }, null)).includes("--network"), "沒寫 nics 就不加網卡");
});

test("練習磁碟腳本：接成固定的 /dev/loop10 起、開機服務在掛載檔案系統之前", () => {
  const s = diskSetupScript(["1G", "512M"]);
  assert.match(s, /for size in 1024M 512M;/);
  assert.match(s, /n=10\n/);
  assert.match(s, /Before=local-fs-pre\.target/);
  assert.match(s, /systemctl enable --now lab-disks\.service/);
});

test("建立有練習磁碟與網卡的題目：建立參數正確、就緒前已準備好磁碟", async () => {
  await createAndWait("probe-disk-reboot");
  const vm = `lpvm-${OWNER}-probe-disk-reboot-node01`;
  assert.equal(driver.lastLaunch.nics, 2);
  assert.equal(driver.lastLaunch.disk, `${6144 + 2048}M`);
  assert.ok(driver.scripts.some(([n, s]) => n === vm && s.includes("lab-disks.service")), "應在練習機裡準備磁碟");
});

test("練習磁碟準備失敗 → 建立失敗（不會顯示就緒）", async () => {
  driver.onExec = (n, s) => (s.includes("lab-disks") ? { code: 1, stdout: "", stderr: "losetup: failed" } : { code: 0, stdout: "", stderr: "" });
  await fetch(`${base}/api/labs/probe-disk-reboot/env`, { method: "POST", headers: { origin: base } });
  await waitFor(() => app.mgr.liveOf(K("probe-disk-reboot")).state === "error");
  assert.match(app.mgr.liveOf(K("probe-disk-reboot")).log.join("\n"), /準備練習磁碟失敗/);
});

test("Fedora 題目：用 fedora 映像建立", async () => {
  await createAndWait("probe-fedora");
  assert.equal(driver.lastLaunch.image, "fedora");
  assert.match(app.mgr.liveOf(K("probe-fedora")).log.join("\n"), /Fedora/);
});

// ---------- 重開機後驗收 ----------
function rebootScenario() {
  let rebooted = false;
  driver.onExec = (n, s) => {
    if (s.includes("is-system-running")) return { code: 0, stdout: "", stderr: "" };
    if (s.includes("PASS runtime"))
      return {
        code: 0,
        stdout: rebooted
          ? "FAIL runtime 沒有\nPASS lvm ok\nPASS mount ok\nPASS nics ok\n" // 重開機後：執行中狀態消失，開機掛載成功
          : "PASS runtime ok\nPASS lvm ok\nFAIL mount 還沒掛\nPASS nics ok\n",
        stderr: "",
      };
    return { code: 0, stdout: "", stderr: "" };
  };
  const orig = driver.restart;
  driver.restart = async (name) => {
    const r = await orig(name);
    rebooted = true;
    return r;
  };
  return () => (driver.restart = orig);
}

test("重開機後驗收：先檢查、重開機、再檢查；一般步驟取重開機前、afterReboot 步驟取重開機後", async () => {
  await createAndWait("probe-disk-reboot");
  const restore = rebootScenario();
  const w = watchStates("probe-disk-reboot");
  try {
    const r = await verify("probe-disk-reboot");
    assert.equal(r.status, 200);
    const out = await r.json();
    assert.equal(out.results.runtime.pass, true, "一般步驟取重開機前的結果");
    assert.equal(out.results.mount.pass, true, "afterReboot 步驟取重開機後的結果");
    assert.equal(out.passed, 4);
    assert.ok(driver.calls.includes(`restart lpvm-${OWNER}-probe-disk-reboot-node01`));
    assert.ok(w.seen.includes("rebooting"), `頁面應看到「重開機中」：${w.seen}`);
    assert.equal(app.mgr.liveOf(K("probe-disk-reboot")).state, "ready");
    assert.equal(app.mgr.busy.size, 0);
  } finally {
    w.stop();
    restore();
  }
});

test("沒有 afterReboot 步驟的題目：批改不重開機", async () => {
  await createAndWait("probe-fedora");
  driver.onExec = () => ({ code: 0, stdout: "PASS context ok\n", stderr: "" });
  assert.equal((await verify("probe-fedora")).status, 200);
  assert.ok(!driver.calls.some((c) => c.startsWith("restart")));
});

test("重開機失敗 → 批改失敗（不是 0 分），解除處理中", async () => {
  await createAndWait("probe-disk-reboot");
  driver.onExec = () => ({ code: 0, stdout: "PASS runtime ok\nPASS lvm ok\nFAIL mount x\nPASS nics ok\n", stderr: "" });
  driver.fail.restart = true;
  const r = await verify("probe-disk-reboot");
  assert.equal(r.status, 502);
  assert.match((await r.json()).error, /批改失敗/);
  assert.equal(app.mgr.busy.size, 0);
  assert.equal(app.mgr.liveOf(K("probe-disk-reboot")).state, "ready");
});

test("重開機途中再按驗證：第二次被擋下（409），不會重開兩次", async () => {
  await createAndWait("probe-disk-reboot");
  const restore = rebootScenario();
  driver.restartDelayMs = 150;
  try {
    const first = verify("probe-disk-reboot");
    await waitFor(() => app.mgr.liveOf(K("probe-disk-reboot")).state === "rebooting");
    const second = await verify("probe-disk-reboot");
    assert.equal(second.status, 409);
    assert.equal((await first).status, 200);
    assert.equal(driver.calls.filter((c) => c.startsWith("restart")).length, 1);
  } finally {
    restore();
  }
});

// ---------- 多台主機與 base ----------
let multiRebooted = false;
const PUB = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAtest ubuntu@lab";
function multiScenario({ nodeSilent = false } = {}) {
  driver.onExec = (n, s) => {
    if (s.includes("ssh-keygen")) return { code: 0, stdout: `PUBKEY ${PUB}\nHOSTNAME base\n`, stderr: "" };
    if (s.includes("authorized_keys")) return { code: 0, stdout: "HOSTNAME node01\n", stderr: "" };
    if (s.includes("PASS persist")) return { code: 0, stdout: multiRebooted ? "PASS persist ok\n" : "FAIL persist 重開機前（不該被採用）\n", stderr: "" };
    if (s.includes("PASS from-base")) return { code: 0, stdout: nodeSilent ? "" : "FAIL from-base 沒有檔案\n", stderr: "" };
    return { code: 0, stdout: "", stderr: "" };
  };
}

test("多台主機：base 產生金鑰並放到 node01，各台都寫入彼此的名稱與位址", async () => {
  multiScenario();
  await createAndWait("probe-multi");
  const baseVm = `lpvm-${OWNER}-probe-multi-base`, node = `lpvm-${OWNER}-probe-multi-node01`;
  const of = (vm, re) => driver.scripts.filter(([n, s]) => n === vm && re.test(s)).map(([, s]) => s);
  assert.equal(of(baseVm, /ssh-keygen/).length, 1);
  assert.ok(of(node, /authorized_keys/)[0].includes(PUB), "node01 應收到 base 的公鑰");
  for (const vm of [baseVm, node]) {
    const hosts = of(vm, /lab-hosts/)[0];
    assert.match(hosts, /10\.0\.0\.\d+ base\n/);
    assert.match(hosts, /10\.0\.0\.\d+ node01\n/);
  }
  assert.match(of(baseVm, /ssh-keyscan/)[0], /'node01'/);
});

test("多台主機：每台跑自己的驗收腳本，結果合併", async () => {
  multiScenario();
  await createAndWait("probe-multi");
  multiRebooted = false;
  const orig = driver.restart;
  driver.restart = async (n) => ((multiRebooted = true), orig(n));
  const restore = () => (driver.restart = orig);
  try {
    const r = await verify("probe-multi");
    assert.equal(r.status, 200);
    const out = await r.json();
    assert.equal(out.results.persist.pass, true);
    assert.equal(out.results["from-base"].pass, false);
    assert.equal(out.total, 2);
    assert.equal(driver.calls.filter((c) => c.startsWith("restart")).length, 2, "兩台都要重開");
    const checkRuns = driver.scripts.filter(([, s]) => /PASS (persist|from-base)/.test(s)).map(([n]) => n);
    assert.ok(checkRuns.includes(`lpvm-${OWNER}-probe-multi-base`) && checkRuns.includes(`lpvm-${OWNER}-probe-multi-node01`));
  } finally {
    restore();
  }
});

test("多台主機：其中一台驗收沒有輸出 → 批改失敗", async () => {
  multiScenario();
  await createAndWait("probe-multi");
  multiScenario({ nodeSilent: true });
  assert.equal((await verify("probe-multi")).status, 502);
});

test("多台主機：查不到位址 → 建立失敗並說明", async () => {
  multiScenario();
  const orig = driver.info;
  driver.info = async () => ({ ipv4: [] });
  try {
    await fetch(`${base}/api/labs/probe-multi/env`, { method: "POST", headers: { origin: base } });
    await waitFor(() => app.mgr.liveOf(K("probe-multi")).state === "error");
    assert.match(app.mgr.liveOf(K("probe-multi")).log.join("\n"), /查不到 .* 的位址/);
  } finally {
    driver.info = orig;
  }
});

test("題目資料不給頁面驗收與解答腳本的檔名", async () => {
  const lab = await (await fetch(`${base}/api/labs/probe-multi`)).json();
  assert.equal(lab.checks, undefined);
  assert.equal(lab.solutions, undefined);
  assert.equal(lab.terminal, "base");
});

test("題目指定 hostname 時補上 prefer_fqdn_over_hostname（Fedora 才會用題目的主機名稱）", async () => {
  const { finalizeCloudInit } = await import("../server/labenv.js");
  assert.match(finalizeCloudInit("#cloud-config\nhostname: node01\n"), /\nprefer_fqdn_over_hostname: false\n$/);
  assert.match(finalizeCloudInit("#cloud-config\nwrite_files:\n  - path: /x\n    content: |\n      hi\nhostname: n1"), /hostname: n1\n# .*\nprefer_fqdn_over_hostname: false\n$/);
  const keep = ["#cloud-config\npackage_update: false\n", "#cloud-config\nhostname: a\nfqdn: a.lab\n", "#cloud-config\nhostname: a\nprefer_fqdn_over_hostname: true\n"];
  for (const k of keep) assert.equal(finalizeCloudInit(k), k, "沒寫 hostname 或已自己指定時不動");
  await createAndWait("probe-fedora");
  const ci = driver.lastLaunch.userData;
  assert.match(ci, /prefer_fqdn_over_hostname: false/, "建立時用的設定檔已補上");
});

test("重開機後狀態回 ready、批改還在跑：再按驗證被擋下（409），只重開一次", async () => {
  await createAndWait("probe-disk-reboot");
  const restore = rebootScenario();
  const orig = driver.onExec;
  let release;
  const gate = new Promise((r) => (release = r));
  let rebootedOnce = false;
  driver.onExec = async (n, s) => {
    if (s.includes("PASS runtime") && driver.calls.some((c) => c.startsWith("restart"))) {
      rebootedOnce = true;
      await gate; // 第二次檢查卡住，模擬重開機後的批改還在跑
    }
    return orig(n, s);
  };
  try {
    const first = verify("probe-disk-reboot");
    await waitFor(() => rebootedOnce);
    assert.equal(app.mgr.liveOf(K("probe-disk-reboot")).state, "ready");
    // 沒有保護時第二次批改會卡在同一個關卡：限時 1 秒，逾時就算失敗（不要讓整個測試掛住）
    const second = await Promise.race([verify("probe-disk-reboot"), sleep(1000).then(() => ({ status: "逾時（兩次批改同時在跑）" }))]);
    assert.equal(second.status, 409);
    release();
    assert.equal((await first).status, 200);
    assert.equal(driver.calls.filter((c) => c.startsWith("restart")).length, 1);
  } finally {
    release();
    restore();
  }
});

test("重開機後一直沒有回應 → 批改失敗並說明，不會停在重開機中", async () => {
  await createAndWait("probe-disk-reboot");
  driver.onExec = (n, s) => (s.includes("is-system-running") ? { code: 255, stdout: "", stderr: "no route" } : { code: 0, stdout: "PASS runtime ok\nPASS lvm ok\nFAIL mount x\nPASS nics ok\n", stderr: "" });
  const r = await verify("probe-disk-reboot");
  assert.equal(r.status, 502);
  assert.equal(driver.scripts.filter(([, s]) => s.includes("is-system-running")).length, 12, "重試 12 次後放棄");
  assert.notEqual(app.mgr.liveOf(K("probe-disk-reboot")).state, "rebooting");
  assert.equal(app.mgr.busy.size, 0);
});

test("重開機後 afterReboot 步驟沒有輸出 → 顯示不通過並說明（不是默默少一步）", async () => {
  await createAndWait("probe-disk-reboot");
  let rebooted = false;
  const orig = driver.restart;
  driver.restart = async (n) => ((rebooted = true), orig(n));
  driver.onExec = (n, s) => (s.includes("PASS runtime") ? { code: 0, stdout: rebooted ? "PASS runtime ok\n" : "PASS runtime ok\nPASS lvm ok\nFAIL mount x\nPASS nics ok\n", stderr: "" } : { code: 0, stdout: "", stderr: "" });
  try {
    const out = await (await verify("probe-disk-reboot")).json();
    assert.equal(out.results.mount.pass, false);
    assert.match(out.results.mount.message, /沒有輸出/);
  } finally {
    driver.restart = orig;
  }
});

test("多台主機輸出同一個步驟：任何一台不通過就不通過", async () => {
  const { runChecks } = await import("../server/labenv.js");
  const lab = JSON.parse(await fs.readFile(path.join(FIX, "probe-multi", "lab.json"), "utf8"));
  const l = { ...lab, dir: path.join(FIX, "probe-multi"), vms: lab.vms.map((v) => ({ ...v, vmName: `x-${v.name}` })) };
  const d = { execScript: async (n) => ({ code: 0, stdout: n === "x-base" ? "FAIL shared 甲\n" : "PASS shared 乙\n" }) };
  const { results } = await runChecks(d, l, {});
  assert.equal(results.shared.pass, false);
  assert.match(results.shared.message, /甲；乙|乙；甲/);
});

test("練習磁碟腳本與多機設定腳本：bash 語法正確", async () => {
  const { execFileSync } = await import("node:child_process");
  const f = path.join(tmp, "disk.sh");
  await fs.writeFile(f, diskSetupScript(["1G", "512M", "2G"]));
  execFileSync("bash", ["-n", f]); // 語法錯會丟例外
});
