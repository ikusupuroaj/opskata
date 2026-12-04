// 練習機管理的安全測試：狀態檔損壞不能誤刪、存檔不能寫壞、出錯不能卡住。
import { test } from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import fs from "node:fs/promises";
import { LabManager } from "../server/lifecycle.js";
import { makeFakeDriver } from "./fake-driver.js";
import { session, sleep, waitFor } from "./helpers.js";

const policy = { idleMin: 30, maxRunMin: 120, deleteAfterStopMin: 480, leaveGraceSec: 600, memReserveMb: 1000, sweepSec: 3600 };
const tmpdir = () => fs.mkdtemp(path.join(os.tmpdir(), "lp-life-"));
const MIN = 60 * 1000;

test("狀態檔損壞：保留壞檔、不刪任何練習機", async () => {
  const dir = await tmpdir();
  const file = path.join(dir, "sessions.json");
  await fs.writeFile(file, '{"lab-a": {"vms": ["lpvm-lab-a-n1"]'); // 寫到一半的檔案
  const d = makeFakeDriver([{ name: "lpvm-lab-a-n1" }, { name: "lpvm-lab-b-n1" }]);
  const m = new LabManager(file, async () => null, d, policy);
  await m.load();
  assert.equal(m.stateTrusted, false);
  await m.sweep();
  assert.equal(d.calls.filter((c) => c.startsWith("remove")).length, 0, "不應刪任何機器");
  assert.equal(d.vms.size, 2);
  assert.ok((await fs.readdir(dir)).some((f) => f.startsWith("sessions.json.corrupt-")), "壞檔應改名保存");
  m.stop();
});

test("合法 JSON 但內容不對（null、陣列、紀錄缺欄位、空機器清單、可變數字含危險字元）都視為損壞", async () => {
  const bads = ["null", "[]", '"x"', '{"a":null}', '{"a":{}}', '{"a":{"vms":[]}}', '{"a":{"vms":["other-vm"],"createdAt":1,"runningSince":1,"lastActivity":1,"stoppedAt":null}}', '{"a":{"vms":["lpvm-a-n1"],"createdAt":"x","runningSince":1,"lastActivity":1,"stoppedAt":null}}', '{"a":{"vms":["lpvm-a-n1"],"createdAt":1,"runningSince":1,"lastActivity":1,"stoppedAt":null,"params":{"u":"x\'; rm -rf /"}}}'];
  for (const bad of bads) {
    const dir = await tmpdir();
    const file = path.join(dir, "sessions.json");
    await fs.writeFile(file, bad);
    const d = makeFakeDriver([{ name: "lpvm-a-n1" }]);
    const m = new LabManager(file, async () => null, d, policy);
    await m.load();
    assert.equal(m.stateTrusted, false, bad);
    await m.sweep();
    assert.equal(d.vms.size, 1, `${bad}：不應刪機器`);
    m.stop();
  }
});

test("合法的狀態檔：照常讀入並信任", async () => {
  const dir = await tmpdir();
  const file = path.join(dir, "sessions.json");
  await fs.writeFile(file, JSON.stringify({ a: session(["lpvm-a-n1"]) }));
  const m = new LabManager(file, async () => null, makeFakeDriver([{ name: "lpvm-a-n1" }]), policy);
  await m.load();
  assert.equal(m.stateTrusted, true);
  assert.ok(m.sessions.a);
  m.stop();
});

test("壞檔無法改名保存時，啟動失敗（不能讓之後的存檔蓋掉證據）", async () => {
  const dir = await tmpdir();
  const file = path.join(dir, "sessions.json");
  await fs.writeFile(file, "{broken");
  await fs.chmod(dir, 0o500); // 資料夾唯讀：讀得到、改不了名
  try {
    const m = new LabManager(file, async () => null, makeFakeDriver(), policy);
    await assert.rejects(m.load());
    m.stop();
  } finally {
    await fs.chmod(dir, 0o700);
  }
});

test("沒有狀態檔（第一次啟動）：正常信任，孤兒照規則刪除", async () => {
  const dir = await tmpdir();
  const d = makeFakeDriver([{ name: "lpvm-orphan-n1" }]);
  const m = new LabManager(path.join(dir, "sessions.json"), async () => null, d, policy);
  await m.load();
  assert.equal(m.stateTrusted, true);
  await m.sweep();
  assert.equal(d.vms.size, 0);
  m.stop();
});

test("孤兒刪不掉時，其他自動規則照樣執行", async () => {
  const dir = await tmpdir();
  const d = makeFakeDriver([{ name: "lpvm-orphan-n1" }, { name: "lpvm-a-n1" }]);
  d.fail.remove = "lpvm-orphan-n1";
  const m = new LabManager(path.join(dir, "s.json"), async () => null, d, policy);
  m.sessions.a = session(["lpvm-a-n1"], { lastActivity: Date.now() - 31 * MIN }); // 已閒置超過 30 分
  await m.sweep();
  assert.equal(d.vms.get("lpvm-a-n1"), "Stopped", "閒置規則應照常把它關機");
  m.stop();
});

test("同時多次存檔：檔案永遠是完整 JSON、不留暫存檔", async () => {
  const dir = await tmpdir();
  const file = path.join(dir, "sessions.json");
  const m = new LabManager(file, async () => null, makeFakeDriver(), policy);
  const writes = [];
  for (let i = 0; i < 50; i++) {
    m.sessions[`lab-${i}`] = session([`lpvm-lab-${i}-n1`]);
    writes.push(m.save());
  }
  await Promise.all(writes);
  const data = JSON.parse(await fs.readFile(file, "utf8"));
  assert.equal(Object.keys(data).length, 50);
  assert.deepEqual((await fs.readdir(dir)).filter((f) => f.includes(".tmp-")), []);
  m.stop();
});

test("刪除失敗：解除處理中，紀錄保留，下次可再試", async () => {
  const dir = await tmpdir();
  const d = makeFakeDriver([{ name: "lpvm-lab-a-n1" }]);
  const m = new LabManager(path.join(dir, "s.json"), async () => null, d, policy);
  m.sessions["lab-a"] = session(["lpvm-lab-a-n1"]);
  d.fail.remove = true;
  await assert.rejects(m.destroy("lab-a"));
  assert.equal(m.busy.has("lab-a"), false);
  assert.ok(m.sessions["lab-a"]);
  d.fail.remove = false;
  await m.destroy("lab-a");
  assert.equal(m.sessions["lab-a"], undefined);
  m.stop();
});

test("開機成功但之後查狀態失敗：不算開機失敗", async () => {
  const dir = await tmpdir();
  const d = makeFakeDriver([{ name: "lpvm-a-n1", state: "Stopped" }]);
  const m = new LabManager(path.join(dir, "s.json"), async () => null, d, policy);
  m.sessions.a = session(["lpvm-a-n1"], { stoppedAt: Date.now() });
  d.listLabVms = async () => {
    throw new Error("multipass list 暫時失敗");
  };
  await m.start("a"); // 不應丟錯
  assert.equal(d.vms.get("lpvm-a-n1"), "Running");
  assert.equal(m.busy.has("a"), false);
  m.stop();
});

test("自動關機失敗時，頁面會看到錯誤而不是一直處理中", async () => {
  const dir = await tmpdir();
  const d = makeFakeDriver([{ name: "lpvm-a-n1" }]);
  d.stop = async () => {
    throw new Error("stop exploded");
  };
  const m = new LabManager(path.join(dir, "s.json"), async () => null, d, policy);
  m.sessions.a = session(["lpvm-a-n1"], { lastActivity: Date.now() - 31 * MIN });
  await m.sweep();
  assert.equal(m.liveOf("a").state, "error");
  assert.equal(m.busy.has("a"), false);
  m.stop();
});

test("狀態檔曾損壞時，重建遇到同名練習機會停下來請人工處理，不會亂刪", async () => {
  const dir = await tmpdir();
  const file = path.join(dir, "s.json");
  await fs.writeFile(file, "{broken");
  const d = makeFakeDriver([{ name: "lpvm-a-n1" }]);
  const m = new LabManager(file, async () => null, d, policy);
  await m.load();
  const lab = { id: "a", dir, vms: [{ name: "n1", vmName: "lpvm-a-n1", image: "24.04", cpus: 1, memory: "1G", cloudInit: "c.yaml" }] };
  assert.equal((await m.create(lab)).ok, true);
  for (let i = 0; i < 100 && m.busy.has("a"); i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(m.liveOf("a").state, "error");
  assert.ok(d.vms.has("lpvm-a-n1"), "不應刪掉同名機器");
  assert.ok(!d.calls.some((c) => c.startsWith("launch")));
  m.stop();
});

test("盤點不會重疊執行", async () => {
  const dir = await tmpdir();
  const d = makeFakeDriver();
  d.listDelayMs = 100;
  const m = new LabManager(path.join(dir, "s.json"), async () => null, d, policy);
  await Promise.all([m.sweep(), m.sweep(), m.sweep()]);
  assert.equal(d.calls.filter((c) => c === "list").length, 1);
  m.stop();
});

test("讀不到 multipass 時，盤點不刪任何東西", async () => {
  const dir = await tmpdir();
  const d = makeFakeDriver([{ name: "lpvm-x-n1" }]);
  d.fail.list = true;
  const m = new LabManager(path.join(dir, "s.json"), async () => null, d, policy);
  await m.sweep();
  assert.equal(d.vms.size, 1);
  m.stop();
});

// ---------- 2026-12-03 階段一補強 ----------
const fakeLab = (id, memory = "2G", disk = "5G") => ({ id, dir: "/nonexistent", vms: [{ name: "n1", vmName: `lpvm-${id}-n1`, memory, disk, cloudInit: "cloud-init.yaml" }] });

test("批改結果存進紀錄：後端重啟後頁面還看得到", async () => {
  const dir = await tmpdir();
  const file = path.join(dir, "sessions.json");
  const results = { results: { s1: { pass: true, message: "ok" } }, passed: 1, total: 1, at: "2026-12-03T00:00:00Z" };
  await fs.writeFile(file, JSON.stringify({ a: session(["lpvm-a-n1"], { results }) }));
  const m = new LabManager(file, async () => null, makeFakeDriver([{ name: "lpvm-a-n1" }]), policy);
  await m.load();
  assert.equal(m.stateTrusted, true);
  assert.deepEqual(m.snapshot("a").results, results);
  m.stop();
});

test("後端剛重啟：離開頁面的倒數至少等到重啟寬限結束", async () => {
  const dir = await tmpdir();
  const file = path.join(dir, "sessions.json");
  await fs.writeFile(file, JSON.stringify({ a: session(["lpvm-a-n1"]) }));
  const d = makeFakeDriver([{ name: "lpvm-a-n1" }]);
  const m = new LabManager(file, async () => null, d, { ...policy, leaveGraceSec: 0.05, restartGraceSec: 0.4 });
  await m.load();
  await m.sweep(); // 沒有頁面連著 → 進入離開倒數
  await sleep(200);
  assert.equal(d.vms.size, 1, "寬限內不應刪除");
  await waitFor(() => d.vms.size === 0, { msg: "寬限結束後應刪除" });
  m.stop();
});

test("同時建立兩題：記憶體會先預留，第二題排隊而不是讓主機超載", async () => {
  const dir = await tmpdir();
  const d = makeFakeDriver();
  d.memMb = 1000 + 2048 + 1000; // 保留 1000：夠開一題 2048，不夠開兩題
  d.listDelayMs = 300; // 讓第一題停在建立中
  const m = new LabManager(path.join(dir, "sessions.json"), async () => null, d, policy);
  const a = await m.create(fakeLab("a"));
  const b = await m.create(fakeLab("b"));
  assert.equal(a.ok, true);
  assert.equal(b.ok, true);
  assert.equal(b.queued, true);
  assert.equal(m.snapshot("b").state, "queued");
  assert.deepEqual([m.snapshot("b").queue.position, m.snapshot("b").queue.running], [1, 1]);
  await waitFor(() => !m.busy.has("a"), { timeoutMs: 5000 });
  assert.equal(m.reserved.size === 0 || m.reserved.has("b"), true, "a 建立結束（不論成敗）要釋放預留");
  m.stop();
});

// 主機上已有一題開著（x），記憶體只剩不到一題
async function busyHost(extra = {}) {
  const dir = await tmpdir();
  const file = path.join(dir, "sessions.json");
  await fs.writeFile(file, JSON.stringify({ x: session(["lpvm-x-n1"]) }));
  const d = makeFakeDriver([{ name: "lpvm-x-n1" }]);
  d.memMb = 1000 + 1500;
  const m = new LabManager(file, async () => null, d, { ...policy, ...extra });
  await m.load();
  return { d, m };
}

test("排隊：前面的練習刪除後自動輪到，先到先建", async () => {
  const { d, m } = await busyHost();
  assert.equal((await m.create(fakeLab("b"))).queued, true);
  d.memMb = 1000 + 5000; // 記憶體夠了，但 b 還在排：後來的 c 也要排在 b 後面
  assert.equal((await m.create(fakeLab("c"))).queued, true);
  assert.deepEqual(m.queue.map((q) => q.id), ["b", "c"]);
  assert.equal(m.snapshot("c").queue.position, 2);
  assert.equal((await m.create(fakeLab("b"))).queued, true, "排隊中再按建立不會重複排");
  assert.equal(m.queue.length, 2);
  d.memMb = 1000 + 2048 + 100; // 只夠一題
  await m.destroy("x");
  await waitFor(() => m.queuePos("b") < 0, { timeoutMs: 3000 });
  assert.notEqual(m.snapshot("b").state, "queued");
  await waitFor(() => !m.busy.has("b"), { timeoutMs: 3000 });
  m.stop();
});

test("排隊：主機上沒有別的練習可等時直接拒絕；取消與離開頁面都會移出隊伍", async () => {
  const dir = await tmpdir();
  const d = makeFakeDriver();
  d.memMb = 1500;
  const m0 = new LabManager(path.join(dir, "sessions.json"), async () => null, d, policy);
  const r = await m0.create(fakeLab("a"));
  assert.equal(r.code, 507);
  assert.match(r.error, /記憶體不足/);
  m0.stop();

  const { m } = await busyHost({ leaveGraceSec: 0.05 });
  await m.create(fakeLab("b"));
  await m.destroy("b", "使用者取消");
  assert.equal(m.queuePos("b"), -1);
  assert.equal(m.snapshot("b").state, "none");
  assert.ok(m.sessions.x, "取消排隊不能動到別人的練習");

  await m.create(fakeLab("c"));
  const res = { write() {} };
  m.attach("c", res);
  m.detach("c", res);
  await waitFor(() => m.queuePos("c") < 0, { timeoutMs: 2000 });
  assert.equal(m.snapshot("c").state, "none");
  m.stop();
});

test("排隊：輪到時正在查主機記憶體，這時取消，就不會建出練習機", async () => {
  const { d, m } = await busyHost();
  await m.create(fakeLab("b"));
  d.memMb = 1000 + 5000;
  d.memDelayMs = 200; // 排隊流程停在查記憶體
  m.pumpQueue();
  await sleep(50);
  await m.destroy("b", "使用者取消");
  await sleep(400);
  assert.equal(m.reserved.has("b"), false);
  assert.equal(m.sessions.b, undefined);
  assert.equal(m.snapshot("b").state, "none");
  assert.equal(m.busy.has("b"), false);
  m.stop();
});

test("排隊：主機上的練習都關了，就算前面有人在排，新來的也直接拒絕", async () => {
  const { d, m } = await busyHost();
  await m.create(fakeLab("b"));
  m.sessions.x.stoppedAt = Date.now(); // x 關機了，等也等不到
  const r = await m.create(fakeLab("c"));
  assert.equal(r.code, 507);
  assert.equal(m.queuePos("c"), -1);
  m.stop();
});

test("硬碟空間不足：拒絕建立並說明", async () => {
  const dir = await tmpdir();
  const d = makeFakeDriver();
  d.diskMb = 3000; // 一台 5G 不夠
  const m = new LabManager(path.join(dir, "sessions.json"), async () => null, d, policy);
  const r = await m.create(fakeLab("a"));
  assert.equal(r.ok, false);
  assert.equal(r.code, 507);
  assert.match(r.error, /硬碟空間不足/);
  assert.equal(m.busy.has("a"), false);
  assert.equal(m.reserved.size, 0);
  m.stop();
});

test("同時多個查狀態：只問 Multipass 一次", async () => {
  const dir = await tmpdir();
  const file = path.join(dir, "sessions.json");
  await fs.writeFile(file, JSON.stringify({ a: session(["lpvm-a-n1"]) }));
  const d = makeFakeDriver([{ name: "lpvm-a-n1" }]);
  d.listDelayMs = 50;
  const m = new LabManager(file, async () => null, d, policy);
  await m.load();
  const states = await Promise.all([m.refresh("a"), m.refresh("a"), m.refresh("a")]);
  assert.deepEqual(states, ["ready", "ready", "ready"]);
  assert.equal(d.calls.filter((c) => c === "list").length, 1);
  m.stop();
});

test("練習網段同一時間只給一組：網路題排隊（不分題目），不用網段的題目不受影響，前一組刪除後自動輪到", async () => {
  const dir = await tmpdir();
  const file = path.join(dir, "sessions.json");
  await fs.writeFile(file, JSON.stringify({ "u1-net-a": session(["lpvm-u1-net-a-n1"], { bridge: true, owner: "u1", labId: "net-a" }) }));
  const d = makeFakeDriver([{ name: "lpvm-u1-net-a-n1" }]);
  const m = new LabManager(file, async () => null, d, policy);
  await m.load();
  const netLab = (key) => ({ ...fakeLab("net-b"), key, owner: key.split("-")[0], vms: [{ ...fakeLab("net-b").vms[0], vmName: `lpvm-${key}-n1`, nics: 1 }] });
  const r = await m.create(netLab("u2-net-b"));
  assert.equal(r.queued, true);
  assert.equal(m.snapshot("u2-net-b").queue.reason, "bridge");
  // 排在後面、不用網段的題目：記憶體夠就直接建，不會被等網段的人擋住
  const plain = { ...fakeLab("plain"), key: "u3-plain", owner: "u3" };
  const p = await m.create(plain);
  assert.equal(p.queued, undefined);
  await waitFor(() => !m.busy.has("u3-plain"), { timeoutMs: 3000 });
  assert.deepEqual(m.queue.map((q) => q.id), ["u2-net-b"]);
  await m.destroy("u1-net-a");
  await waitFor(() => m.queuePos("u2-net-b") < 0, { timeoutMs: 3000 });
  assert.notEqual(m.snapshot("u2-net-b").state, "queued");
  await waitFor(() => !m.busy.has("u2-net-b"), { timeoutMs: 3000 });
  m.stop();
});

test("holdings：列出每個人已建立、建立中、排隊中的練習", async () => {
  const { m } = await busyHost();
  assert.equal((await m.create({ ...fakeLab("b"), key: "u9-b", owner: "u9", ip: "10.0.0.9" })).queued, true);
  const h = m.holdings();
  assert.deepEqual(
    h.map((x) => [x.key, x.owner, x.ip, x.queued]).sort(),
    [["u9-b", "u9", "10.0.0.9", true], ["x", null, null, false]],
  );
  m.stop();
});

test("練習網段：網路題閒置關機就讓出網段，排隊的人輪到；原本那組要再開機時會被擋下並說明", async () => {
  const dir = await tmpdir();
  const file = path.join(dir, "sessions.json");
  await fs.writeFile(file, JSON.stringify({ "u1-net-a": session(["lpvm-u1-net-a-n1"], { bridge: true, owner: "u1", labId: "net-a" }) }));
  const d = makeFakeDriver([{ name: "lpvm-u1-net-a-n1" }]);
  const m = new LabManager(file, async () => null, d, policy);
  await m.load();
  const lab = { ...fakeLab("net-b"), key: "u2-net-b", owner: "u2", vms: [{ ...fakeLab("net-b").vms[0], vmName: "lpvm-u2-net-b-n1", nics: 1 }] };
  assert.equal((await m.create(lab)).reason, "bridge");
  await m.halt("u1-net-a", "閒置超過 30 分鐘，已自動關機");
  await waitFor(() => m.queuePos("u2-net-b") < 0, { timeoutMs: 3000 });
  // u2 建立中（佔著網段）：u1 想開機會被擋
  await m.start("u1-net-a");
  assert.match(m.snapshot("u1-net-a").error || "", /練習網段/);
  assert.notEqual(d.vms.get("lpvm-u1-net-a-n1"), "Running");
  await waitFor(() => !m.busy.has("u2-net-b"), { timeoutMs: 3000 });
  m.stop();
});

test("練習網段：關機的網路題開機途中（還沒全部開完）也算佔著網段，別人的網路題要排隊", async () => {
  const dir = await tmpdir();
  const file = path.join(dir, "sessions.json");
  await fs.writeFile(file, JSON.stringify({ "u1-net-a": session(["lpvm-u1-net-a-n1"], { bridge: true, owner: "u1", labId: "net-a", stoppedAt: Date.now() }) }));
  const d = makeFakeDriver([{ name: "lpvm-u1-net-a-n1", state: "Stopped" }]);
  const m = new LabManager(file, async () => null, d, policy);
  await m.load();
  m.busy.add("u1-net-a"); // 模擬 start 進行中
  const lab = { ...fakeLab("net-b"), key: "u2-net-b", owner: "u2", vms: [{ ...fakeLab("net-b").vms[0], vmName: "lpvm-u2-net-b-n1", nics: 1 }] };
  assert.equal((await m.create(lab)).reason, "bridge");
  m.busy.delete("u1-net-a");
  m.stop();
});
