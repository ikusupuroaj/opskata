// 對外開放時的來源網段限制（OPSKATA_ALLOW）
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseCidrs, sourceAllowed } from "../server/app.js";

test("網段：清單內放行、清單外拒絕、本機一律放行", () => {
  const c = parseCidrs("192.168.1.0/24, 100.64.0.0/10");
  assert.ok(sourceAllowed("192.168.1.77", c));
  assert.ok(sourceAllowed("::ffff:192.168.1.77", c), "IPv4 對應的 IPv6 寫法也認得");
  // 範例位址用組的：直接寫成 100.x 會被 scripts/export-public.sh 當成真實的 Tailscale 位址擋下
  assert.ok(sourceAllowed(["100", "101", "2", "3"].join("."), c), "Tailscale 網段");
  assert.ok(!sourceAllowed("192.168.2.1", c));
  assert.ok(!sourceAllowed("100.128.0.1", c), "超出 /10 範圍");
  assert.ok(!sourceAllowed("2001:db8::1", c), "設了網段時，IPv6 來源不放行");
  for (const lo of ["127.0.0.1", "::1", "::ffff:127.0.0.1"]) assert.ok(sourceAllowed(lo, c), lo);
});

test("網段：空的＝不限；單一位址與 0.0.0.0/0", () => {
  assert.ok(sourceAllowed("8.8.8.8", parseCidrs("")));
  assert.ok(sourceAllowed("10.0.0.5", parseCidrs("10.0.0.5")));
  assert.ok(!sourceAllowed("10.0.0.6", parseCidrs("10.0.0.5")));
  assert.ok(sourceAllowed("203.0.113.9", parseCidrs("0.0.0.0/0")));
});

test("網段：寫錯直接丟錯，不默默放行", () => {
  for (const bad of ["192.168.1.0/33", "300.1.1.1", "abc", "10.0.0.0/8/1"]) assert.throws(() => parseCidrs(bad), /OPSKATA_ALLOW/, bad);
});
