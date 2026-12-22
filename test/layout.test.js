// 練習頁的畫面：每一題在手機與桌機寬度有沒有超出畫面；離開、回來時即時連線有沒有關掉、接回。用真的 Chrome 測，沒有 Chrome 的電腦會跳過。
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createApp } from "../server/app.js";
import { makeFakeDriver } from "./fake-driver.js";
import { launchChrome, NO_CHROME } from "./chrome.js";
import { waitFor } from "./helpers.js";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const WIDTHS = [320, 360, 375, 1280];

let chrome, app, port, tmp;
before(async () => {
  if (NO_CHROME) return;
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lp-layout-"));
  app = createApp({ root: ROOT, driver: makeFakeDriver(), stateFile: path.join(tmp, "sessions.json") });
  ({ port } = await app.start({ port: 0, host: "127.0.0.1", sweep: false }));
  chrome = await launchChrome();
});
after(async () => {
  await chrome?.close();
  await app?.close();
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
});

/** 在網頁裡執行：列出右邊超出畫面的元素。直接看元素位置，所以把超出的部分藏起來（overflow: hidden）也算沒過 */
const overflow = () => {
  const W = document.documentElement.clientWidth, bad = [];
  if (document.documentElement.scrollWidth > W) bad.push(`整頁寬 ${document.documentElement.scrollWidth}`);
  for (const n of document.querySelectorAll("header *, main *")) {
    if (n.closest(".visually-hidden, .xterm")) continue;
    const text = document.createRange();
    text.selectNodeContents(n);
    const right = Math.max(n.getBoundingClientRect().right, text.getBoundingClientRect().right);
    if (right > W + 0.5) bad.push(`${n.className || n.tagName} 超出 ${Math.ceil(right - W)}：${n.textContent.trim().slice(0, 40)}`);
  }
  return bad.slice(0, 4);
};

test(`練習頁破版：每一題在 ${WIDTHS.join("、")} 寬度都不超出畫面（剛打開、提示全開、最長的隨機內容、驗證沒過）`, { skip: NO_CHROME, timeout: 120000 }, () => chrome.withPage({}, async (page) => {
  const bad = [];
  const measure = async (what) => { for (const w of WIDTHS) { await page.resize(w); const o = await page.run(overflow); if (o.length) bad.push(`${what}，寬 ${w}：${o.join("；")}`); } };
  const ids = fs.readdirSync(path.join(ROOT, "labs")).filter((d) => fs.existsSync(path.join(ROOT, "labs", d, "lab.json")));
  assert.ok(ids.length >= 36, "練習題變少了，檢查讀取的位置對不對");
  for (const id of ids) {
    await page.goto(`http://127.0.0.1:${port}/lab.html?id=${id}`);
    await page.wait(() => !!document.querySelector(".step") && !/檢查中/.test(document.getElementById("env-label").textContent), `${id} 沒有載入`);
    await measure(`${id} 剛打開`);
    // 隨機出題時每個可變內容都抽到最長的，提示全部打開，驗證結果帶一長串不能斷開的字
    await page.run(() => {
      env.params = Object.fromEntries(Object.entries(lab.params || {}).map(([k, v]) => [k, [...(v.choices || [v.default])].map(String).sort((a, b) => b.length - a.length)[0]]));
      renderLab();
      for (const b of document.querySelectorAll(".step__hints button")) for (let i = 0; i < 9 && !b.disabled; i++) b.click();
      showResults({ passed: 0, total: lab.steps.length, results: Object.fromEntries(lab.steps.map((s) => [s.id, { pass: false, message: `找不到 ${"long_file_name_".repeat(5)}.service` }])) });
    });
    await measure(`${id} 全部展開`);
  }
  assert.deepEqual(page.errors, [], "網頁出現程式錯誤");
  assert.deepEqual(bad, [], `\n${bad.join("\n")}`);
}));

test("練習頁：同一分頁連開 9 題不會卡住；離開就斷線，按「上一頁」回來會接回即時狀態", { skip: NO_CHROME, timeout: 120000 }, () => {
  const open = () => [...app.mgr.live].flatMap(([key, l]) => [...l.listeners].map(() => key.replace(/^[^-]+-/, ""))); // 伺服器端還開著的連線屬於哪幾題
  const only = (id) => waitFor(() => open().join() === id, { timeoutMs: 8000, msg: `應該只剩 ${id} 的連線` }).catch((e) => { throw new Error(`${e.message}，實際是：${open().join("、") || "沒有"}`); });
  return chrome.withPage({}, async (page) => {
    await waitFor(() => !open().length, { timeoutMs: 8000, msg: "前一項測試的連線沒有斷" });
    const ids = fs.readdirSync(path.join(ROOT, "labs")).filter((d) => fs.existsSync(path.join(ROOT, "labs", d, "lab.json"))).slice(0, 9);
    for (const id of ids) {
      await page.goto(`http://127.0.0.1:${port}/lab.html?id=${id}`);
      await only(id);
      await page.run(() => { window.__same = true; }); // 記號：回上一頁時還在，代表是暫留的舊頁，不是重新載入
    }
    const prev = ids.at(-2);
    await page.back();
    await page.wait((id) => location.search.includes(id), "沒有回到上一頁", prev);
    assert.equal(await page.run(() => window.__same), true, "這台 Chrome 沒有暫留舊頁，驗不到接回連線");
    await only(prev);
    // 真的收得到新狀態
    const key = [...app.mgr.live].find(([, l]) => l.listeners.size)[0];
    app.mgr.publish(key, { state: "creating" });
    await page.wait(() => /建立中/.test(document.getElementById("env-label").textContent), "回到上一頁後，畫面沒有跟著更新狀態");
    assert.deepEqual(page.errors, []);
  });
});
