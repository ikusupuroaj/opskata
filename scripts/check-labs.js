#!/usr/bin/env node
// 題目格式檢查：檢查 labs/ 底下每一題的 lab.json、cloud-init、check.sh、solution.sh 與可變數字。
// 用法：node scripts/check-labs.js        （npm test 也會跑同樣的檢查）
// 有任何錯誤時結束碼為 1。
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkAllLabs } from "../server/params.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const report = await checkAllLabs(ROOT);
let bad = 0;
for (const r of report) {
  if (r.errors.length) {
    bad++;
    console.log(`[不通過] ${r.id}`);
    for (const e of r.errors) console.log(`    - ${e}`);
  } else console.log(`[通過]   ${r.id}`);
}
console.log(`\n共 ${report.length} 題，${report.length - bad} 題通過${bad ? `，${bad} 題要修正` : ""}。`);
process.exit(bad ? 1 : 0);
