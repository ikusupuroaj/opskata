// 多人共用主機：每個瀏覽器有自己的練習機、終端機只給本人、每人同時只能開一題、每台電腦同時只能開一題。
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import fs from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createApp, ownerOfToken, SECURITY } from "../server/app.js";
import { makeFakeDriver } from "./fake-driver.js";
import { waitFor, sleep } from "./helpers.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const LAB = "lfcs-users-accounts"; // 1 台：main
const LAB2 = "lfcs-users-acl"; // 1 台：node01
const A = "a".repeat(32);
const B = "b".repeat(32);
const policy = { idleMin: 30, maxRunMin: 120, deleteAfterStopMin: 480, leaveGraceSec: 600, memReserveMb: 1000, sweepSec: 3600 };

let app, base, port, driver, tmp;
before(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), "lp-multi-"));
  driver = makeFakeDriver();
  app = createApp({ root: ROOT, driver, stateFile: path.join(tmp, "sessions.json"), policy, security: { ...SECURITY, ratePerMin: 1000, maxPerUser: 1, maxPerIp: 0 } });
  ({ port } = await app.start({ port: 0, host: "127.0.0.1", sweep: false }));
  base = `http://127.0.0.1:${port}`;
});
after(async () => {
  await app.close();
  await fs.rm(tmp, { recursive: true, force: true });
});
beforeEach(async () => {
  await waitFor(() => app.mgr.busy.size === 0, { timeoutMs: 5000 });
  for (const k of Object.keys(app.mgr.sessions)) delete app.mgr.sessions[k];
  app.mgr.queue.length = 0;
  app.mgr.live.clear();
  app.mgr.reserved.clear();
  driver.vms.clear();
  app.mgr.invalidateList();
});

const as = (token) => (p, method = "GET") => fetch(base + p, { method, headers: { cookie: `lp_uid=${token}`, origin: base } });
const key = (token, lab) => `${ownerOfToken(token)}-${lab}`;
const ready = (token, lab) => waitFor(() => app.mgr.liveOf(key(token, lab)).state === "ready", { timeoutMs: 5000 });

test("第一次來沒有憑證：發一個（HttpOnly），之後帶著它就是同一個人", async () => {
  const r = await fetch(base + "/");
  const c = r.headers.get("set-cookie");
  assert.match(c, /^lp_uid=[a-f0-9]{32};/);
  assert.match(c, /HttpOnly/);
  const again = await as(A)("/");
  assert.equal(again.headers.get("set-cookie"), null, "已有憑證就不再發");
});

test("兩個人開同一題：各自一套練習機，互不影響", async () => {
  assert.equal((await as(A)(`/api/labs/${LAB}/env`, "POST")).status, 202);
  assert.equal((await as(B)(`/api/labs/${LAB}/env`, "POST")).status, 202);
  await ready(A, LAB);
  await ready(B, LAB);
  const va = `lpvm-${ownerOfToken(A)}-${LAB}-main`;
  const vb = `lpvm-${ownerOfToken(B)}-${LAB}-main`;
  assert.ok(driver.vms.has(va) && driver.vms.has(vb));
  // B 刪除自己的，A 的還在
  assert.equal((await as(B)(`/api/labs/${LAB}/env`, "DELETE")).status, 202);
  await waitFor(() => !driver.vms.has(vb) && app.mgr.liveOf(key(B, LAB)).state === "none");
  assert.ok(driver.vms.has(va));
  assert.equal((await (await as(A)(`/api/labs/${LAB}/env`)).json()).state, "ready");
  assert.equal((await (await as(B)(`/api/labs/${LAB}/env`)).json()).state, "none");
});

const raw = (req) =>
  new Promise((resolve) => {
    let buf = "";
    const s = net.connect(port, "127.0.0.1", () => s.write(req));
    s.on("data", (d) => {
      buf += d;
      if (buf.includes("\r\n\r\n")) s.destroy();
    });
    s.on("close", () => resolve(buf));
    s.on("error", () => resolve(buf));
    setTimeout(() => s.destroy(), 2000);
  });
const ws = (lab, cookie) =>
  `GET /api/labs/${lab}/terminal HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: http://127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n${cookie ? `Cookie: lp_uid=${cookie}\r\n` : ""}\r\n`;

test("終端機只給本人：別人連不到、沒有憑證直接拒絕", async () => {
  await as(A)(`/api/labs/${LAB}/env`, "POST");
  await ready(A, LAB);
  assert.equal(Number((await raw(ws(LAB, A))).split(" ")[1]), 101);
  assert.equal(Number((await raw(ws(LAB, B))).split(" ")[1]), 409, "B 沒有這一題的練習機");
  assert.equal(Number((await raw(ws(LAB, null))).split(" ")[1]), 403);
  await sleep(50);
});

test("每人同時只能開一題：開第二題會被擋並說明；確認改開（replace）會刪掉第一題再建第二題", async () => {
  await as(A)(`/api/labs/${LAB}/env`, "POST");
  await ready(A, LAB);
  const r = await as(A)(`/api/labs/${LAB2}/env`, "POST");
  assert.equal(r.status, 409);
  const body = await r.json();
  assert.equal(body.conflict.mine, true);
  assert.equal(body.conflict.labs[0].id, LAB);
  assert.ok(body.conflict.labs[0].title);
  // 重建同一題不算第二題
  assert.equal((await as(A)(`/api/labs/${LAB}/env`, "POST")).status, 202);
  await ready(A, LAB);
  // 別人不受 A 的限制
  assert.equal((await as(B)(`/api/labs/${LAB2}/env`, "POST")).status, 202);
  await ready(B, LAB2);
  const rp = await as(A)(`/api/labs/${LAB2}/env?replace=1`, "POST");
  assert.equal(rp.status, 202);
  assert.ok(!app.mgr.sessions[key(A, LAB)], "第一題應已刪除");
  await ready(A, LAB2);
  assert.ok(app.mgr.sessions[key(B, LAB2)], "replace 不能動到別人的");
});

test("每台電腦同時只能開一題（擋無痕視窗多開）：不同憑證、同一個位址會被擋，而且不能用 replace 刪別人的", async () => {
  const sec = { ...SECURITY, ratePerMin: 1000, maxPerUser: 1, maxPerIp: 1, limitLoopback: true };
  const d2 = makeFakeDriver();
  const t2 = await fs.mkdtemp(path.join(os.tmpdir(), "lp-multi-ip-"));
  const app2 = createApp({ root: ROOT, driver: d2, stateFile: path.join(t2, "sessions.json"), policy, security: sec });
  const { port: p2 } = await app2.start({ port: 0, host: "127.0.0.1", sweep: false });
  const b2 = `http://127.0.0.1:${p2}`;
  const call = (token, p, method = "POST") => fetch(b2 + p, { method, headers: { cookie: `lp_uid=${token}`, origin: b2 } });
  try {
    assert.equal((await call(A, `/api/labs/${LAB}/env`)).status, 202);
    await waitFor(() => app2.mgr.liveOf(key(A, LAB)).state === "ready", { timeoutMs: 5000 });
    const r = await call(B, `/api/labs/${LAB2}/env`);
    assert.equal(r.status, 409);
    const body = await r.json();
    assert.equal(body.conflict.mine, false);
    assert.match(body.error, /另一個瀏覽器或無痕視窗/);
    assert.equal((await call(B, `/api/labs/${LAB2}/env?replace=1`)).status, 409);
    assert.ok(app2.mgr.sessions[key(A, LAB)], "不能刪到別的視窗的練習");
    // 那邊結束後就能開
    await call(A, `/api/labs/${LAB}/env`, "DELETE");
    await waitFor(() => !app2.mgr.sessions[key(A, LAB)]);
    assert.equal((await call(B, `/api/labs/${LAB2}/env`)).status, 202);
    await waitFor(() => !app2.mgr.busy.size, { timeoutMs: 5000 });
  } finally {
    await app2.close();
    await fs.rm(t2, { recursive: true, force: true });
  }
});

test("沒帶憑證的操作一律拒絕（不會建出沒人刪得掉的練習機）；題目內容照常可讀", async () => {
  const launches = () => driver.calls.filter((c) => c.startsWith("launch")).length;
  const before = launches();
  const r = await fetch(`${base}/api/labs/${LAB}/env`, { method: "POST", headers: { origin: base } });
  assert.equal(r.status, 403);
  assert.match((await r.json()).error, /重新整理/);
  await sleep(50);
  assert.equal(launches(), before);
  assert.equal((await fetch(`${base}/api/labs/${LAB}`)).status, 200);
});

test("同一個人同時送兩個建立不同題的請求：只會開成一題", async () => {
  driver.memDelayMs = 100; // 讓「檢查名額」到「登記預留」之間有等待
  const [r1, r2] = await Promise.all([as(A)(`/api/labs/${LAB}/env`, "POST"), as(A)(`/api/labs/${LAB2}/env`, "POST")]);
  driver.memDelayMs = 0;
  assert.deepEqual([r1.status, r2.status].sort(), [202, 409]);
  await waitFor(() => app.mgr.busy.size === 0, { timeoutMs: 5000 });
  assert.equal(app.mgr.holdings().filter((h) => h.owner === ownerOfToken(A)).length, 1);
});

test("Cookie 用 SameSite=Lax：從別的網站點連結進來也認得出是同一個人", async () => {
  const c = (await fetch(base + "/")).headers.get("set-cookie");
  assert.match(c, /SameSite=Lax/);
});
