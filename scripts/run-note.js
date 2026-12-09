#!/usr/bin/env node
// 學習筆記指令檢查：把 learn/<編號>.html 裡標 data-run 的指令區塊依序抽出來，組成一支 bash 腳本印到標準輸出。
// 用法：node scripts/run-note.js public/learn/S1.html [--prelude 檔案] | ssh 主機 'multipass exec 測試機 -- sudo bash -s'
//   --prelude：先執行的準備指令（例如建立練習磁碟、假網卡），不寫在筆記裡。
// 每個區塊前會印出「== 區塊 n」，任何一行失敗就停（set -euo pipefail），結束碼非 0。

import fs from "node:fs";

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith("--") && args[args.indexOf(a) - 1] !== "--prelude");
const pi = args.indexOf("--prelude");
if (!file) {
  console.error("用法：node scripts/run-note.js <筆記.html> [--prelude 檔案]");
  process.exit(2);
}
const html = fs.readFileSync(file, "utf8");
const decode = (s) =>
  s.replace(/<[^>]+>/g, "")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");
const blocks = [...html.matchAll(/<pre data-run[^>]*>([\s\S]*?)<\/pre>/g)].map((m) => decode(m[1]).trim());
if (!blocks.length) {
  console.error(`${file} 沒有標 data-run 的指令區塊`);
  process.exit(1);
}
let out = "set -euo pipefail\nexport DEBIAN_FRONTEND=noninteractive\n";
if (pi >= 0) out += `# ---- 準備（不在筆記裡）\n${fs.readFileSync(args[pi + 1], "utf8")}\n`;
blocks.forEach((b, i) => {
  out += `echo "== 區塊 ${i + 1}／${blocks.length}"\n${b}\n`;
});
out += `echo "== 全部 ${blocks.length} 個區塊執行完畢"\n`;
process.stdout.write(out);
