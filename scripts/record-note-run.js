#!/usr/bin/env node
// 學習筆記「實跑紀錄」：note-vm.sh 在全新測試機跑完筆記指令（含重開機檢查）且成功時，呼叫本程式把結果寫進 docs/note-runs.json。
// 紀錄的是「筆記指令的指紋」（data-run 區塊抽出後的 sha256）：之後筆記的指令只要改了一個字，指紋就對不上，
// npm test（test/learn.test.js）會失敗，提醒要用 note-vm.sh 重跑。只改說明文字不影響指紋。
// 用法：node scripts/record-note-run.js <public/learn/代號.html> --image 24.04 [--disks 1G,1G] [--prelude 檔]... [--after-reboot '指令'] [--size 2,2G,10G]
// 也可以只算指紋：node scripts/record-note-run.js --hash <筆記.html>

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const LOG = path.join(ROOT, "docs", "note-runs.json");

export function noteHash(notePath) {
  const script = execFileSync("node", [path.join(ROOT, "scripts", "run-note.js"), notePath], { encoding: "utf8" });
  return crypto.createHash("sha256").update(script).digest("hex");
}

function main(argv) {
  if (argv[0] === "--hash") {
    process.stdout.write(noteHash(argv[1]) + "\n");
    return;
  }
  const note = argv[0];
  if (!note || !fs.existsSync(note)) {
    console.error("用法：node scripts/record-note-run.js <public/learn/代號.html> --image 24.04 [--disks …] [--prelude …] [--after-reboot …]");
    process.exit(2);
  }
  const abs = path.resolve(note);
  // 只記正式筆記；暫存區的實驗副本不記
  if (path.dirname(abs) !== path.join(ROOT, "public", "learn")) {
    console.log("== 不是 public/learn 底下的筆記，不寫實跑紀錄");
    return;
  }
  const opts = { image: "24.04", disks: "", preludes: [], afterReboot: "", size: "" };
  for (let i = 1; i < argv.length; i += 2) {
    const k = argv[i], v = argv[i + 1] ?? "";
    if (k === "--image") opts.image = v;
    else if (k === "--disks") opts.disks = v;
    else if (k === "--prelude") opts.preludes.push(v);
    else if (k === "--after-reboot") opts.afterReboot = v;
    else if (k === "--size") opts.size = v;
  }
  const id = path.basename(abs, ".html");
  const log = fs.existsSync(LOG) ? JSON.parse(fs.readFileSync(LOG, "utf8")) : {};
  log[id] = {
    hash: noteHash(abs),
    date: new Date().toISOString().slice(0, 10),
    image: opts.image,
    disks: opts.disks,
    preludes: opts.preludes,
    afterReboot: opts.afterReboot,
    ...(opts.size ? { size: opts.size } : {}),
    result: "pass",
  };
  const sorted = Object.fromEntries(Object.keys(log).sort().map((k) => [k, log[k]]));
  fs.writeFileSync(LOG, JSON.stringify(sorted, null, 2) + "\n");
  console.log(`== 已寫入實跑紀錄 docs/note-runs.json：${id}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
