// 網頁終端機：斷線後保留一段時間，同一個分頁回來就接回原本的 shell；該關的時候（重開機、關機、逾時、交卷、關服務）一定要關。
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import fs from "node:fs";
import os from "node:os";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createApp, ownerOfToken, SECURITY } from "../server/app.js";
import { makeFakeDriver } from "./fake-driver.js";
import { launchChrome, NO_CHROME } from "./chrome.js";
import { waitFor, sleep, session } from "./helpers.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const LAB = "lfcs-users-accounts";
const [A, B] = ["a".repeat(32), "b".repeat(32)];
const SID = "sid-aaaaaaaa";
const keyOf = (t) => `${ownerOfToken(t)}-${LAB}`;
const vmOf = (t) => `lpvm-${ownerOfToken(t)}-${LAB}-main`;
const tmps = [];
after(() => tmps.forEach((t) => fs.rmSync(t, { recursive: true, force: true })));

/** 假的 shell：記得自己是第幾個，會把收到的字印回來 */
function withShells(d) {
  d.list = [];
  d.shell = async () => {
    if (d.shellDelayMs) await sleep(d.shellDelayMs);
    const p = new EventEmitter();
    p.no = d.list.push(p);
    for (const k of ["stdin", "stdout", "stderr"]) p[k] = new PassThrough();
    p.typed = "";
    p.stdin.on("data", (b) => { p.typed += b; p.stdout.write(b); });
    p.kill = () => { if (p.dead) return; p.dead = true; setImmediate(() => p.emit("close", 0)); };
    p.stdout.write(`shell#${p.no} $ `);
    return p;
  };
  return d;
}
async function boot({ keepSec = 60, maxTerminals = 10 } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lp-term-"));
  tmps.push(tmp);
  const driver = withShells(makeFakeDriver());
  const policy = { idleMin: 30, maxRunMin: 120, deleteAfterStopMin: 480, leaveGraceSec: keepSec, restartGraceSec: 0, memReserveMb: 1000, sweepSec: 3600 };
  const app = createApp({ root: ROOT, driver, stateFile: path.join(tmp, "s.json"), policy, security: { ...SECURITY, maxTerminals, ratePerMin: 1000 } });
  const { port } = await app.start({ port: 0, host: "127.0.0.1", sweep: false });
  for (const t of [A, B]) { driver.vms.set(vmOf(t), "Running"); app.mgr.sessions[keyOf(t)] = session([vmOf(t)]); }
  /** 開一條終端機連線；text 是收到的全部文字 */
  const open = async (sid = SID, token = A, where = `labs/${LAB}`) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/api/${where}/terminal?cols=90&rows=30${sid ? `&sid=${sid}` : ""}`, { headers: { cookie: `lp_uid=${token}`, origin: `http://127.0.0.1:${port}` } });
    ws.binaryType = "arraybuffer";
    const c = { ws, text: "", closed: false, drop: async () => { ws.close(); await waitFor(() => c.closed); await sleep(20); }, has: (s) => waitFor(() => c.text.includes(s), { msg: `沒收到「${s}」，只有 ${JSON.stringify(c.text.slice(-200))}` }) };
    ws.onmessage = (e) => (c.text += typeof e.data === "string" ? e.data : Buffer.from(e.data).toString("utf8"));
    ws.onclose = () => (c.closed = true);
    await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = () => no(new Error("連不上終端機")); });
    return c;
  };
  return { app, driver, port, open, alive: () => driver.list.filter((p) => !p.dead).map((p) => p.no) };
}
const REPLAY = "\x1b]7777;replay\x07"; // 後端在補送內容前送的記號
const frame = (op, text) => Buffer.concat([Buffer.from([0x80 | op, 0x80 | Buffer.byteLength(text), 0, 0, 0, 0]), Buffer.from(text)]);
/** 對方當掉或網路卡住的連線：收到結束通知也不回應、不關 */
async function rawTerminal(port, sid) {
  const s = net.connect({ port, host: "127.0.0.1", allowHalfOpen: true });
  s.on("error", () => {});
  s.write(`GET /api/labs/${LAB}/terminal?cols=80&rows=24&sid=${sid} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: http://127.0.0.1:${port}\r\nCookie: lp_uid=${A}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`);
  await new Promise((r) => s.once("data", r));
  return s;
}
const run = (name, opt, fn) => test(name, { timeout: 20000 }, async () => { const e = await boot(opt); try { await fn(e); } finally { await e.app.close(); } });

run("斷線後回來：接回同一個 shell，看得到之前和離開期間的輸出，打字也送到原本那個", {}, async ({ open, driver, alive }) => {
  const a = await open();
  await a.has("shell#1 $");
  a.ws.send("cd /srv");
  await a.has("cd /srv");
  await a.drop();
  assert.deepEqual(alive(), [1], "離開時不能馬上關掉");
  driver.list[0].stdout.write("離開期間的輸出");
  const b = await open();
  await b.has("離開期間的輸出");
  assert.match(b.text.replace(REPLAY, ""), /^\x1bc.*shell#1 \$ cd \/srv離開期間的輸出$/s, "先清畫面再補，才不會重複");
  b.ws.send("X");
  await waitFor(() => driver.list[0].typed.endsWith("X"));
  assert.equal(driver.list.length, 1);
  await waitFor(() => driver.resizes.length === 2, { msg: "接回後要讓全螢幕程式（vim、top）重畫" });
  assert.deepEqual(driver.resizes, [[90, 29], [90, 30]]);
});

run("不是同一個分頁、同一個人、同一題：一律拿不到別人的 shell；沒帶分頁代號就照舊一斷線就關", {}, async ({ open, driver, alive }) => {
  await (await open()).drop();
  for (const [sid, token] of [["sid-bbbbbbbb", A], [SID, B], ["../../x", A]]) {
    const c = await open(sid, token);
    await c.has("$");
    assert.doesNotMatch(c.text, /shell#1 /, `${sid} 接到了別人的 shell`);
  }
  assert.equal(driver.list.length, 4);
  for (const [i, bad] of ["", "short", "x".repeat(41)].entries()) {
    const n = await open(bad);
    await n.has(`shell#${5 + i}`);
    await n.drop();
    await waitFor(() => driver.list[4 + i].dead, { msg: `代號「${bad}」不合格，不該保留` });
  }
  assert.ok(alive().includes(1));
});

run("超過保留時間就關掉；時間內回來會取消倒數", { keepSec: 0.4 }, async ({ open, driver, alive }) => {
  const a = await open();
  await a.has("$");
  await a.drop();
  const b = await open();
  await sleep(700);
  assert.deepEqual(alive(), [1], "接回後不能再被倒數關掉");
  await b.drop();
  await waitFor(() => driver.list[0].dead, { timeoutMs: 2000, msg: "逾時沒有關掉" });
  await (await open()).has("shell#2");
});

run("練習機重開機、關機、刪除：保留中的馬上關，開著的之後也不能接回", {}, async ({ app, open, driver, alive }) => {
  const parked = await open(), live = await open("sid-bbbbbbbb"), other = await open(SID, B);
  await waitFor(() => driver.list.length === 3);
  await parked.drop();
  await other.drop(); // 別人的也在保留中
  app.mgr.publish(keyOf(A), { state: "rebooting" });
  await waitFor(() => alive().length === 2, { msg: "保留中的 shell 沒有關" });
  app.mgr.publish(keyOf(A), { state: "ready" });
  await live.drop();
  await waitFor(() => alive().length === 1, { msg: "重開機前的 shell 又被留下來" });
  await (await open(SID, B)).has("shell#3"); // 別人的不受影響
  await (await open()).has("shell#4");
  await (await open("sid-bbbbbbbb")).has("shell#5");
});

run("shell 還在準備時就重開機：準備好也要關掉，不能留下沒人收的程序", {}, async ({ app, open, driver, alive }) => {
  driver.shellDelayMs = 200;
  const a = await open();
  await a.drop();
  app.mgr.publish(keyOf(A), { state: "rebooting" });
  await waitFor(() => driver.list.length === 1);
  await waitFor(() => alive().length === 0);
});

run("同一個代號又連進來（複製分頁、舊連線還沒斷）：新的接手，舊的收到說明而且不會自動重連", {}, async ({ open, driver, alive }) => {
  const a = await open();
  await a.has("$");
  const b = await open();
  await waitFor(() => a.closed);
  assert.match(a.text, /改在另一個分頁使用[\s\S]*\[終端機連線已結束\]/);
  await b.has("shell#1");
  await sleep(50);
  b.ws.send("Y");
  await waitFor(() => driver.list[0].typed === "Y");
  assert.deepEqual(alive(), [1]);
});

run("兩條連線同時搶著開：只會有一個 shell", {}, async ({ open, driver }) => {
  driver.shellDelayMs = 100;
  const [, b] = [await open(), await open()];
  await b.has("shell#1 $");
  await sleep(150);
  assert.equal(driver.list.length, 1);
});

run("終端機滿了：先關掉最久沒人用的保留 shell；都有人在用才拒絕", { maxTerminals: 2 }, async ({ open, alive, driver }) => {
  for (const s of ["sid-11111111", "sid-22222222"]) { const c = await open(s); await c.has("$"); await c.drop(); }
  const c = await open("sid-33333333"); await c.has("shell#3");
  await waitFor(() => driver.list[0].dead);
  assert.deepEqual(alive(), [2, 3]);
  await (await open("sid-22222222")).has("shell#2");
  await (await open("sid-44444444")).has("太多");
  assert.equal(driver.list.length, 3);
});

run("離開期間 shell 自己結束：回來拿到新的", {}, async ({ open, driver }) => {
  const a = await open(); await a.has("$"); await a.drop();
  driver.list[0].kill();
  await sleep(30);
  await (await open()).has("shell#2");
});

run("補送的輸出：太長只留最近的，全螢幕等模式要補回；沒有換行也不切壞中文和控制碼", {}, async ({ open, driver }) => {
  const a = await open(); await a.has("$");
  const out = driver.list[0].stdout;
  out.write("\x1b[?1049h\x1b[?25l\x1b[?25h");
  for (let i = 0; i < 80; i++) out.write(`${"中".repeat(1000)}\n`.repeat(3));
  out.write("\x1b[31m結尾");
  await a.has("結尾"); await a.drop();
  const b = await open(); await b.has("結尾");
  assert.ok(b.text.length < 400000 / 3, `補送太多：${b.text.length}`);
  assert.ok(b.text.replace(REPLAY, "").startsWith("\x1bc\x1b[?1049h\x1b[?25h中"), JSON.stringify(b.text.slice(0, 60)));
  assert.ok(!b.text.includes("\ufffd"), "中文被切壞");
  for (const [sid, unit, good] of [["sid-cccccccc", "中", /^\x1bc中/], ["sid-dddddddd", "\x1b[12;20H\x1b[31mab", /^\x1bc\x1b\[/]]) {
    for (const shift of ["", "x", "xx"]) { // 位移不同，切點才會落在字的不同位置
      const c = await open(sid + (shift || "o")); await c.has("$");
      driver.list.at(-1).stdout.write(shift + unit.repeat(Math.ceil(400000 / Buffer.byteLength(unit))) + "END");
      await c.has("END"); await c.drop();
      const e = await open(sid + (shift || "o")); await e.has("END");
      const text = e.text.replace(REPLAY, "");
      assert.match(text.slice(0, 40), good);
      assert.ok(!text.includes("\ufffd"), "中文被切壞");
      await e.drop();
    }
  }
});

run("被接手的舊連線：之後送來的按鍵和改大小都不算", {}, async ({ open, driver, port }) => {
  const old = await rawTerminal(port, SID);
  await waitFor(() => driver.list.length === 1);
  const b = await open(); await b.has("shell#1");
  await waitFor(() => driver.resizes.length === 2);
  old.write(frame(0x1, "OLD"));
  old.write(frame(0x2, '{"resize":[50,20]}'));
  await sleep(300);
  assert.equal(driver.list[0].typed, "");
  assert.equal(driver.resizes.length, 2);
  old.destroy();
});

run("shell 準備中換了視窗大小：準備好後要套用最新的大小", {}, async ({ open, driver }) => {
  driver.shellDelayMs = 400;
  const a = await open();
  a.ws.send(new TextEncoder().encode('{"resize":[132,40]}'));
  await a.has("$");
  await waitFor(() => driver.resizes.length > 0, { msg: "準備中的改大小不見了" });
  assert.deepEqual(driver.resizes.at(-1), [132, 40]);
});

for (const how of ["被接手", "shell 自己結束"]) test(`關閉服務：對方不回應的半開連線（${how}）也要切斷`, { timeout: 10000 }, async () => {
  const e = await boot();
  const old = await rawTerminal(e.port, SID);
  await waitFor(() => e.driver.list.length === 1);
  if (how === "被接手") await (await e.open()).has("shell#1");
  else e.driver.list[0].kill();
  await sleep(50);
  const done = await Promise.race([e.app.close().then(() => true), sleep(2000).then(() => false)]);
  old.destroy();
  assert.ok(done, "後端 2 秒內沒有關閉");
});

test("關閉服務：保留中和使用中的 shell 都要關，不能拖住", { timeout: 10000 }, async () => {
  const e = await boot();
  const a = await e.open(); await a.has("$"); await a.drop();
  const b = await e.open("sid-bbbbbbbb"); await b.has("$");
  const timers = []; // 關閉之後又排了倒數的話，程序會多等 2 分鐘才結束
  const real = globalThis.setTimeout;
  globalThis.setTimeout = (fn, ms, ...x) => (ms >= 60000 && timers.push(ms), real(fn, ms, ...x));
  const t = Date.now();
  await e.app.close();
  assert.ok(e.driver.list.every((p) => p.dead));
  assert.ok(Date.now() - t < 2000);
  await waitFor(() => b.closed);
  await sleep(50);
  globalThis.setTimeout = real;
  assert.deepEqual(timers, [], "關閉後又排了保留倒數");
});

test("關閉服務：剛好有終端機還在查狀態，也要關得掉，不能再開 shell", { timeout: 10000 }, async () => {
  const e = await boot();
  let asked = false;
  e.app.mgr.refresh = async () => { asked = true; await sleep(300); return "ready"; };
  const s = net.connect({ port: e.port, host: "127.0.0.1", allowHalfOpen: true });
  s.on("error", () => {});
  s.write(`GET /api/labs/${LAB}/terminal?sid=${SID} HTTP/1.1\r\nHost: 127.0.0.1:${e.port}\r\nOrigin: http://127.0.0.1:${e.port}\r\nCookie: lp_uid=${A}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`);
  await waitFor(() => asked);
  const done = await Promise.race([e.app.close().then(() => true), sleep(2000).then(() => false)]);
  await sleep(400);
  s.destroy();
  assert.ok(done, "後端 2 秒內沒有關閉");
  assert.equal(e.driver.list.length, 0, "關閉後還開出 shell");
});

run("模擬考試交卷：斷線保留中的終端機也要切斷", {}, async ({ app, driver, open, alive }) => {
  const owner = ownerOfToken(A), vm = { name: "base", vmName: `lpvm-${owner}-exam-base-base` }, key = `${owner}-exam-base`;
  driver.vms.set(vm.vmName, "Running");
  app.mgr.sessions[key] = session([vm.vmName]);
  app.exams.terminalLab = () => ({ id: "exam-base", key, owner, vms: [vm], terminal: "base" });
  app.mgr.refresh = async () => "ready";
  const a = await open(SID, A, "exam"); await a.has("$"); await a.drop();
  await (await open(SID, A, "exam")).has("shell#1");
  assert.equal(app.exams.sockets.get(owner).size, 1, "接回不能重複登記");
  for (const s of app.exams.sockets.get(owner)) s.destroy(); // 交卷時 #cut 做的事
  await waitFor(() => alive().length === 0);
  assert.equal(app.exams.sockets.get(owner).size, 0);
});

test("真的瀏覽器：按「上一頁」和重新整理都接回原本的終端機", { skip: NO_CHROME, timeout: 60000 }, async () => {
  const { app, driver, port } = await boot();
  const chrome = await launchChrome();
  try {
    await chrome.withPage({}, async (p) => {
      const B0 = `http://127.0.0.1:${port}`;
      const screen = () => [...Array(term.buffer.active.length).keys()].map((i) => term.buffer.active.getLine(i).translateToString(true)).join("\n");
      await p.goto(`${B0}/`);
      await p.run(() => localStorage.setItem("lp.tour.v1", "done"));
      await p.goto(`${B0}/lab.html?id=warmup-first-steps`);
      await p.wait(() => !document.getElementById("btn-create").hidden, "沒有建立按鈕");
      await p.run(() => document.getElementById("btn-create").click());
      await p.wait(() => typeof term !== "undefined" && term && socket?.readyState === 1, "終端機沒連上");
      await waitFor(() => driver.list.length === 1);
      driver.list[0].stdout.write("\r\nMARK-1");
      await p.goto(`${B0}/practice.html`);
      driver.list[0].stdout.write("\r\nMARK-2");
      await p.back();
      await p.wait(() => socket?.readyState === 1 && /MARK-2/.test([...Array(term.buffer.active.length).keys()].map((i) => term.buffer.active.getLine(i).translateToString(true)).join("")), "上一頁回來沒接回");
      const s1 = await p.run(screen);
      assert.equal(s1.match(/MARK-1/g).length, 1, `畫面重複：${s1}`);
      await p.goto(`${B0}/lab.html?id=warmup-first-steps`);
      await p.wait(() => typeof term !== "undefined" && term && /MARK-2/.test([...Array(term.buffer.active.length).keys()].map((i) => term.buffer.active.getLine(i).translateToString(true)).join("")), "重新整理沒接回");
      assert.equal(driver.list.length, 1, "開出了新的終端機");
      // 焦點回報、問顏色、問游標：瀏覽器平常會自動回話，補送時不能把回話打進 shell
      driver.list[0].stdout.write("\x1b[?1004h\x1b[?1004l\x1b]10;?;?\x07\x1b[6;1n\x1b[6n\x1b[c\r\nMARK-3");
      await sleep(300);
      const typed = driver.list[0].typed;
      assert.ok(typed.length > 0, "這個測試要有東西可擋：平常應該會自動回話");
      await p.goto(`${B0}/lab.html?id=warmup-first-steps`);
      await p.wait(() => typeof term !== "undefined" && term && /MARK-3/.test([...Array(term.buffer.active.length).keys()].map((i) => term.buffer.active.getLine(i).translateToString(true)).join("")), "沒接回");
      await sleep(300);
      assert.equal(driver.list[0].typed, typed, "補送時自動打字進 shell");
      assert.equal(await p.run(() => { replaying = true; disconnectTerminal(""); connectTerminal(); return replaying; }), false, "上一條連線補送到一半斷線，新連線會打不了字");
      await p.wait(() => socket?.readyState === 1 && !replaying, "沒接回");
      await sleep(300);
      await p.run(() => socket.send("k") || term.input("Z"));
      await waitFor(() => driver.list[0].typed.endsWith("kZ"), { msg: "補送完之後打字沒反應" });
    });
  } finally {
    await chrome.close();
    await app.close();
  }
});
