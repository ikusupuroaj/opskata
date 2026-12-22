#!/usr/bin/env node
// 解答腳本自動測試：在真的練習機上確認「驗收腳本」判得對。要在裝了 Multipass 的練習主機上執行。
// 用法：node scripts/selftest-lab.js <題目 id>|--all [--rounds N] [--labs-root <資料夾>] [--exam]
//   --labs-root：題目放在別的資料夾（例如 test/labs 的測試用題目，不會出現在入口頁），預設 labs/
//   --exam：模擬考試模式。建好後把各台主機改成考試名稱（q07-node01 這種，和模擬考試同一支程式），
//           標準解答裡的主機名稱也換成考試名稱再執行，確認題目在模擬考試裡照樣做得出來、批改照樣對（含重開機後）。
//   --keep：不通過時保留測試機（除錯用，用完要手動刪除）
//   --reboot：做完標準解答後一律先重開機再驗收（確認作答撐得過意外重開機，例如 Multipass 崩潰恢復時練習機被重開）
//
// 每一輪：開全新的測試機（含練習磁碟、額外網卡、多台主機互連，和網站同一套程式 server/labenv.js）
//        → 驗收一次（應該全部不通過，否則驗收太寬鬆）
//        → 執行標準解答 → 再驗收一次（有「重開機後才算數」的步驟時會先重開機；應該全部通過）→ 刪除測試機。
// 第 1 輪用預設值（固定練習），第 2 輪起隨機抽值（預設共 2 輪）。
// 測試機名稱以 lptest- 開頭：opskata 後端只管 lpvm- 開頭的機器，不會把測試機當孤兒刪掉。
// 每次驗收都會印出每台機器花了幾秒：網站上每支驗收腳本最多只等 60 秒（drivers/multipass.js 的預設），
// 自動測試給 5 分鐘，所以超過 40 秒標「⚠ 太慢」（學員按驗收時主機一忙就可能逾時），超過 60 秒直接算不通過。
// 每一題約需 2～3 分鐘（第一次下載映像要更久）。有任何一輪失敗時結束碼為 1。
import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import * as driver from "../server/drivers/multipass.js";
import { checkAllLabs, drawParams, renderText } from "../server/params.js";
import { finalizeCloudInit, launchOptions, provision, rebootAll, runChecks, runSolutions, verifyLab, examAlias, vmHostnames, renameHosts, examRenameScript } from "../server/labenv.js";

const { run } = driver;
const LONG = { timeoutMs: 5 * 60 * 1000 }; // 標準解答可能要裝套件（apt／dnf），每支腳本給 5 分鐘
const SITE_LIMIT_S = 60; // 網站上驗收腳本的執行上限（秒）
const SLOW_S = 40; // 超過就警告

// 計時用：驗收時把每支腳本花的秒數記到 checkTimes（label 為 null 時不記，例如重開機後等待開機完成的指令）
let checkLabel = null;
let checkTimes = [];
const viaCount = {}; // 驗收走哪條路：ssh＝直接連，multipass＝退路
const timedDriver = {
  ...driver,
  async execScript(name, script, opts) {
    const t0 = Date.now();
    const r = await driver.execScript(name, script, opts);
    viaCount[r.via || "?"] = (viaCount[r.via || "?"] || 0) + 1;
    if (checkLabel) checkTimes.push({ label: checkLabel, vm: name, s: (Date.now() - t0) / 1000 });
    return r;
  },
};
const slowWarnings = [];
driver.useNamePattern(/^lptest-[a-z0-9-]{1,50}$/); // 本程序只操作 lptest- 測試機
driver.init(); // 和網站一樣用 opskata 自己的金鑰直接 ssh 進測試機（資料夾同網站：OPSKATA_DATA 或 state/）

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const opt = (k) => (args.indexOf(k) >= 0 ? args[args.indexOf(k) + 1] : undefined);
const rounds = opt("--rounds") !== undefined ? Number(opt("--rounds")) : 2;
const labsRoot = path.resolve(opt("--labs-root") || path.join(ROOT, "labs"));
const target = args.find((a, i) => !a.startsWith("--") && !["--rounds", "--labs-root"].includes(args[i - 1]));
const examMode = args.includes("--exam");
const keepOnFail = args.includes("--keep"); // 失敗時不刪測試機（除錯用）
const forceReboot = args.includes("--reboot"); // 解答後一律重開機再驗收
const EXAM_INDEX = 6; // 模擬考試模式用第 7 題的名稱（q07-…）
if ((!target && !args.includes("--all")) || !(rounds >= 1)) {
  console.log("用法：node scripts/selftest-lab.js <題目 id>|--all [--rounds N] [--labs-root <資料夾>] [--exam]");
  process.exit(2);
}

const report = await checkAllLabs(ROOT, labsRoot);
const ids = args.includes("--all") ? report.map((r) => r.id) : [target];
const say = (s) => console.log(`[${new Date().toTimeString().slice(0, 8)}] ${s}`);

// 這一輪建立中的測試機：按 Ctrl+C 中斷時也要刪掉
let current = [];
async function removeAll(names) {
  const left = [];
  for (const n of names) {
    const r = await run(["delete", "--purge", n], { timeoutMs: 180000 });
    if (r.code !== 0) left.push(n);
  }
  return left;
}
process.on("SIGINT", async () => {
  console.log("\n收到中斷，刪除測試機後結束…");
  const left = await removeAll(current);
  if (left.length) console.log(`以下測試機沒刪掉，請手動執行 multipass delete --purge：${left.join(" ")}`);
  process.exit(130);
});

// 開始前提醒：上次中斷可能留下 lptest- 測試機（後端只清 lpvm- 開頭的，不會幫忙刪）
{
  const r = await run(["list", "--format", "csv"], { timeoutMs: 30000 });
  const stale = r.stdout.split("\n").map((l) => l.split(",")[0]).filter((n) => n.startsWith("lptest-"));
  if (stale.length) console.log(`注意：主機上有之前留下的測試機，不需要的話請手動刪除：multipass delete --purge ${stale.join(" ")}\n`);
}

async function oneRound(lab0, dir, round) {
  const params = drawParams(lab0.params, { random: round > 1 });
  say(`第 ${round} 輪（${round > 1 ? "隨機" : "預設值"}）：${Object.entries(params).map(([k, v]) => `${k}=${v}`).join(" ") || "沒有可變數字"}`);
  const tag = crypto.randomBytes(2).toString("hex");
  const vms = lab0.vms.map((v) => ({ ...v, vmName: `lptest-${tag}-${v.name}` }));
  const lab = { ...lab0, dir, vms, terminal: lab0.terminal || vms[0].name, verifyOn: lab0.verifyOn || vms[0].name }; // 和 app.js 的 loadLab 相同的預設
  current = vms.map((v) => v.vmName);
  checkTimes = []; // 每輪一開始就清空：這輪在建機階段就失敗時，不會印出上一輪的秒數
  checkLabel = null;
  const problems = [];
  try {
    for (const v of vms) {
      const ci = finalizeCloudInit(renderText(await fs.readFile(path.join(dir, v.cloudInit), "utf8"), params));
      say(`  建立 ${v.vmName}…`);
      const r = await driver.launch(v.vmName, launchOptions(v, ci));
      if (r.code !== 0) throw new Error(`建立 ${v.vmName} 失敗：${r.stderr.trim()}`);
    }
    for (const v of vms) {
      const r = await driver.waitCloudInit(v.vmName);
      if (r.code !== 0) throw new Error(`${v.vmName} 初始設定失敗：${(r.stderr || r.stdout).trim()}`);
    }
    await provision(driver, lab, (l) => say(`  ${l}`));
    let solDriver = driver;
    if (examMode) {
      const hn = await vmHostnames(lab);
      const map = Object.fromEntries(vms.map((v) => [hn[v.name], examAlias(EXAM_INDEX, hn[v.name])]));
      const hosts = [];
      for (const v of vms) hosts.push({ ip: (await driver.info(v.vmName))?.ipv4?.[0], alias: map[hn[v.name]], name: v.name, hostname: hn[v.name], vmName: v.vmName });
      if (hosts.some((h) => !h.ip)) throw new Error("查不到測試機的位址，無法改成考試名稱");
      for (const h of hosts) {
        const r = await driver.execScript(h.vmName, examRenameScript(h.alias, hosts));
        if (r.code !== 0) throw new Error(`${h.vmName} 改成考試名稱失敗：${(r.stderr || "").trim().slice(-300)}`);
      }
      say(`  已改成考試名稱：${hosts.map((h) => h.alias).join("、")}`);
      // 標準解答裡的主機名稱換成考試名稱（考生看到的題目文字就是這樣）；驗收腳本不換（模擬考試也不換）
      solDriver = { ...driver, execScript: (name, script, o) => driver.execScript(name, renameHosts(script, map), o) };
    }
    const stepIds = lab.steps.map((s) => s.id);

    // 作答前只檢查、不重開機（省時間）：「不作答但重開機後反而通過」的 afterReboot 步驟這裡抓不到，是已知取捨
    checkTimes = [];
    checkLabel = "作答前";
    const before = await runChecks(timedDriver, lab, params, LONG);
    checkLabel = null;
    if (!before.results) throw new Error(`作答前批改失敗（驗收腳本沒有輸出）：${before.problem}`);
    const early = stepIds.filter((id) => before.results[id]?.pass);
    const silent = stepIds.filter((id) => !before.results[id]);
    if (early.length) problems.push(`還沒作答就通過（驗收太寬鬆）：${early.join("、")}`);
    if (silent.length) problems.push(`作答前驗收沒有輸出這些步驟的結果（驗收腳本可能中途停掉）：${silent.join("、")}`);
    if (!early.length && !silent.length) say("  作答前驗收：全部不通過（正確）");

    problems.push(...(await runSolutions(solDriver, lab, params, LONG)));

    if (forceReboot) {
      say("  解答完成，先重開機（--reboot）…");
      await rebootAll(timedDriver, lab);
    }
    checkLabel = "作答後";
    const after = await verifyLab(timedDriver, lab, params, {
      execOpts: LONG,
      reboot: async () => {
        checkLabel = null;
        await rebootAll(timedDriver, lab);
        checkLabel = "重開機後";
      },
    });
    checkLabel = null;
    if (!after.results) throw new Error(`作答後批改失敗：${after.problem}`);
    const notPass = stepIds.filter((id) => !after.results[id]?.pass);
    if (notPass.length) {
      problems.push(`照標準解答做完仍不通過：${notPass.map((id) => `${id}（${after.results[id]?.message || "沒有輸出"}）`).join("、")}`);
      // 診斷：各台目前的位址、主機名稱與 /etc/hosts（重開機後位址或名稱表變了常是原因）
      for (const v of vms) {
        const ip = (await driver.info(v.vmName))?.ipv4?.join(",");
        const r = await driver.execScript(v.vmName, "hostname; grep -E '# (lab|exam)-hosts$' /etc/hosts || true\n");
        say(`  [診斷] ${v.name} 位址 ${ip}；${(r.stdout || "").trim().replace(/\n/g, " ｜ ")}`);
      }
    }
    else say(`  作答後驗收${lab.steps.some((s) => s.afterReboot) ? "（含重開機後檢查）" : ""}：${stepIds.length}/${stepIds.length} 通過（正確）`);
  } catch (err) {
    problems.push(err.message);
  } finally {
    checkLabel = null;
    if (checkTimes.length) {
      const short = (vm) => vm.replace(`lptest-${tag}-`, "");
      say(`  驗收耗時：${checkTimes.map((t) => `${t.label} ${short(t.vm)} ${t.s.toFixed(1)} 秒${t.s > SITE_LIMIT_S ? "（✗ 超過網站上限）" : t.s > SLOW_S ? "（⚠ 太慢）" : ""}`).join("、")}`);
      for (const t of checkTimes) {
        const where = `${t.label}驗收 ${short(t.vm)} 花了 ${t.s.toFixed(1)} 秒`;
        if (t.s > SITE_LIMIT_S) problems.push(`${where}，超過網站的 ${SITE_LIMIT_S} 秒上限，學員按驗收會逾時`);
        else if (t.s > SLOW_S) slowWarnings.push(`${path.basename(dir)} 第 ${round} 輪：${where}（網站上限 ${SITE_LIMIT_S} 秒）`);
      }
    }
    if (keepOnFail && problems.length) {
      say(`  --keep：保留測試機供檢查，用完請手動刪除：multipass delete --purge ${vms.map((v) => v.vmName).join(" ")}`);
      current = [];
      return problems;
    }
    const left = await removeAll(vms.map((v) => v.vmName));
    current = [];
    if (left.length) problems.push(`測試機沒刪掉，請手動執行 multipass delete --purge ${left.join(" ")}`);
    else say("  已刪除測試機");
  }
  return problems;
}

let failed = 0;
for (const id of ids) {
  const r = report.find((x) => x.id === id);
  if (!r) {
    console.log(`[不通過] ${id}：找不到這一題`);
    failed++;
    continue;
  }
  if (r.errors.length) {
    console.log(`[不通過] ${id}：格式檢查沒過，先執行 node scripts/check-labs.js 修正`);
    failed++;
    continue;
  }
  const dir = path.join(labsRoot, id);
  const lab = JSON.parse(await fs.readFile(path.join(dir, "lab.json"), "utf8"));
  say(`== ${id}${examMode ? "（模擬考試模式）" : ""}`);
  const problems = [];
  for (let i = 1; i <= rounds; i++) problems.push(...(await oneRound(lab, dir, i)).map((p) => `第 ${i} 輪：${p}`));
  if (problems.length) {
    failed++;
    console.log(`[不通過] ${id}`);
    for (const p of problems) console.log(`    - ${p}`);
  } else console.log(`[通過]   ${id}（${rounds} 輪）`);
}
if (slowWarnings.length) {
  console.log(`\n⚠ 驗收偏慢（超過 ${SLOW_S} 秒，網站上主機一忙就可能逾時，建議縮短等待時間）：`);
  for (const w of slowWarnings) console.log(`    - ${w}`);
}
console.log(`\n共 ${ids.length} 題，${ids.length - failed} 題通過${failed ? `，${failed} 題要修正` : ""}。`);
console.log(`驗收連線方式：${Object.entries(viaCount).map(([k, v]) => `${k} ${v} 次`).join("、") || "（沒有）"}`);
process.exit(failed ? 1 : 0);
