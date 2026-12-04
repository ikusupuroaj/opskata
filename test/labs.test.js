// 題庫格式檢查：labs/ 底下每一題都要通過（新增題目時 npm test 就會擋下格式錯誤）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { checkAllLabs } from "../server/params.js";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("labs/ 底下每一題都通過格式檢查", async () => {
  const report = await checkAllLabs(ROOT);
  assert.ok(report.length > 0, "至少要有一題");
  const bad = report.filter((r) => r.errors.length);
  assert.deepEqual(bad, [], bad.map((r) => `${r.id}:\n  ${r.errors.join("\n  ")}`).join("\n"));
});
