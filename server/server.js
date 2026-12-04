// opskata 維運修煉場：後端啟動程式（零 npm 相依）
// 用法：node server/server.js   （預設只聽 127.0.0.1:8790，從筆電用 ssh -L 轉接）
// 資料資料夾：環境變數 OPSKATA_DATA（安裝版是 /var/lib/opskata）；沒設定時用程式資料夾裡的 state/（開發用）
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as driver from "./drivers/multipass.js";
import { createApp } from "./app.js";
import { POLICY } from "./lifecycle.js";
import { checkLicense } from "./license.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DATA = process.env.OPSKATA_DATA || path.join(ROOT, "state");
const VERSION = (() => { try { return fs.readFileSync(path.join(ROOT, "VERSION"), "utf8").trim(); } catch { return "dev"; } })();
const HOST = process.env.LAB_HOST || "127.0.0.1";
const PORT = Number(process.env.LAB_PORT || 8790);
const stamp = () => new Date().toISOString();

// 最後一道防線：漏網的非同步錯誤只寫紀錄，不讓服務停掉。
process.on("unhandledRejection", (err) => {
  console.error(`[${stamp()}] 未處理的錯誤（服務繼續執行）：`, err);
});
// 同步例外代表程式狀態可能已不一致：寫紀錄後結束，交給外部自動重啟。
process.on("uncaughtException", (err) => {
  console.error(`[${stamp()}] 嚴重錯誤，服務結束：`, err);
  process.exit(1);
});

// 授權檢查（開源版一律通過；見 license.js）
const license = await checkLicense();
if (!license.ok) {
  console.error(`[${stamp()}] 授權檢查沒通過，服務不啟動：${license.reason}`);
  process.exit(2);
}

driver.init({ dataDir: DATA }); // opskata 自己進練習機用的 ssh 金鑰
const app = createApp({ root: ROOT, driver, stateFile: path.join(DATA, "sessions.json") });
await app.start({ port: PORT, host: HOST });
console.log(`opskata ${VERSION} 已啟動：http://${HOST}:${PORT}/（${license.edition}；資料 ${DATA}）`);
// 沒有 HTTPS：預設只聽本機，學員經 ssh 通道連進來，通道本身已加密。改成對外開放時要提醒（COMMERCIAL_PLAN D-14）。
if (!["127.0.0.1", "::1", "localhost"].includes(HOST)) {
  console.warn(`[${stamp()}] 注意：後端聽在 ${HOST}，別台電腦可以直接連，而且沒有加密（HTTP）。建議改回 LAB_HOST=127.0.0.1、用 ssh 通道連線；一定要開放時，請在前面加一層 HTTPS，並把網址的主機名稱加進 LAB_ALLOWED_HOSTS。`);
}
console.log(`自動規則：閒置 ${POLICY.idleMin} 分關機｜連續開機 ${POLICY.maxRunMin} 分關機｜關機 ${POLICY.deleteAfterStopMin} 分後刪除｜離開頁面 ${POLICY.leaveGraceSec} 秒後刪除｜保留主機記憶體 ${POLICY.memReserveMb} MB、硬碟 ${POLICY.diskReserveMb} MB｜重啟後寬限 ${POLICY.restartGraceSec} 秒`);

const shutdown = async (sig) => {
  console.log(`[${stamp()}] 收到 ${sig}，正在關閉…`);
  await app.close().catch(() => {});
  process.exit(0);
};
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
