// 題目的「可變數字」：抽值、填值、帶進驗收腳本，以及題目格式檢查。
import { test } from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import fs from "node:fs/promises";
import { drawParams, renderText, shellPrelude, validateLab } from "../server/params.js";

const SPEC = {
  user: { choices: ["alice", "carol", "emma"], default: "alice" },
  uid: { int: [2000, 2990], step: 10, default: 2000 },
  expire: { date: ["2027-01-01", "2028-12-31"], default: "2027-12-31" },
};
// 可重現的亂數：依序回傳給定的數字
const seq = (...xs) => () => xs.shift();

test("固定練習：一律用預設值", () => {
  assert.deepEqual(drawParams(SPEC), { user: "alice", uid: "2000", expire: "2027-12-31" });
  assert.deepEqual(drawParams({}), {});
});

test("隨機出題：值落在範圍內、照步進、日期格式正確", () => {
  const p = drawParams(SPEC, { random: true, rng: seq(0.99, 0.5, 0) });
  assert.equal(p.user, "emma");
  assert.equal(Number(p.uid) % 10, 0);
  assert.ok(Number(p.uid) >= 2000 && Number(p.uid) <= 2990);
  assert.equal(p.expire, "2027-01-01");
  for (let i = 0; i < 300; i++) {
    const r = drawParams(SPEC, { random: true });
    assert.ok(SPEC.user.choices.includes(r.user));
    assert.ok(Number(r.uid) >= 2000 && Number(r.uid) <= 2990 && Number(r.uid) % 10 === 0, r.uid);
    assert.match(r.expire, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(r.expire >= "2027-01-01" && r.expire <= "2028-12-31", r.expire);
  }
});

test("填值：替換 {{名稱}}，不認得的保留原樣", () => {
  assert.equal(renderText("useradd -u {{uid}} {{ user }}; {{nope}}", { uid: "2010", user: "carol" }), "useradd -u 2010 carol; {{nope}}");
  assert.equal(renderText(undefined, {}), undefined);
});

test("帶進驗收腳本：變成 P_ 開頭的變數，加在腳本最前面", () => {
  const out = shellPrelude({ user: "carol", expire: "2027-05-01" });
  assert.equal(out, "P_user='carol'\nP_expire='2027-05-01'\n");
  assert.throws(() => shellPrelude({ user: "a'; rm -rf /" }), /不合法/);
});

// ---------- 格式檢查 ----------
async function makeLab(over = {}, files = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "lp-lab-"));
  const lab = {
    title: "t", exam: "LFCS", domain: "d", competency: "c", competencyId: "U1", minutes: 10,
    vms: [{ name: "main", image: "24.04", cpus: 1, memory: "1G", disk: "5G", cloudInit: "cloud-init.yaml" }],
    terminal: "main", verifyOn: "main",
    scenario: "幫 {{user}} 開帳號",
    params: { user: { choices: ["alice", "carol"], default: "alice" } },
    steps: [{ id: "s1", title: "建立 {{user}}", detail: "d", hints: ["a", "b", "useradd {{user}}"] }],
    task: { host: "node01", text: "Create user {{user}}." },
    ...over,
  };
  const all = {
    "cloud-init.yaml": "#cloud-config\nhostname: node01\n",
    "check.sh": '#!/usr/bin/env bash\nid "$P_user" && echo "PASS s1 ok" || echo "FAIL s1 no"\n',
    "solution.sh": '#!/usr/bin/env bash\nuseradd "$P_user"\n',
    ...files,
  };
  for (const [f, c] of Object.entries(all)) if (c !== null) await fs.writeFile(path.join(dir, f), c);
  return { lab, dir };
}
const errorsOf = async (over, files) => {
  const { lab, dir } = await makeLab(over, files);
  try {
    return await validateLab(lab, { dir, competencyIds: ["U1", "U2"] });
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
};
const has = (errs, re) => assert.ok(errs.some((e) => re.test(e)), `應該有符合 ${re} 的錯誤，實際：\n${errs.join("\n")}`);

test("格式正確的題目：沒有錯誤", async () => {
  assert.deepEqual(await errorsOf(), []);
});

test("暖身題：不寫 competencyId 也合格；寫了反而不行", async () => {
  assert.deepEqual(await errorsOf({ warmup: true, competencyId: undefined }), []);
  has(await errorsOf({ warmup: true }), /暖身題不要寫 competencyId/);
  has(await errorsOf({ warmup: "yes", competencyId: undefined }), /warmup/);
  has(await errorsOf({ competencyId: undefined }), /competencyId/);
});

test("格式檢查：抓得到常見錯誤", async () => {
  has(await errorsOf({ competencyId: "Z9" }), /competencyId/);
  has(await errorsOf({ terminal: "nope" }), /terminal/);
  has(await errorsOf({ vms: [{ name: "main", image: "24.04", cpus: 1, memory: "1X", disk: "5G", cloudInit: "cloud-init.yaml" }] }), /memory/);
  has(await errorsOf({ steps: [{ id: "s1", title: "t", detail: "d", hints: ["a", "b"] }] }), /hints/);
  has(await errorsOf({ steps: [{ id: "s1", title: "t", detail: "d", hints: ["a", "b", "c"] }, { id: "s1", title: "t", detail: "d", hints: ["a", "b", "c"] }] }), /重複/);
  has(await errorsOf({}, { "check.sh": null }), /check\.sh/);
  has(await errorsOf({}, { "solution.sh": null }), /solution\.sh/);
  has(await errorsOf({}, { "cloud-init.yaml": null }), /cloud-init\.yaml/);
});

test("格式檢查：可變數字", async () => {
  has(await errorsOf({ scenario: "{{ghost}}" }), /ghost.*沒有宣告/);
  has(await errorsOf({}, { "check.sh": 'echo "PASS s1 $P_ghost"\n' }), /P_ghost.*沒有宣告/);
  has(await errorsOf({}, { "check.sh": 'echo "PASS s1 {{user}}"\n' }), /check\.sh.*\{\{/);
  has(await errorsOf({ params: { user: { choices: ["alice"], default: "alice" }, unused: { choices: ["x"], default: "x" } } }), /unused.*沒有用到/);
  has(await errorsOf({ params: { user: { choices: ["alice", "carol"] } } }), /user.*default/);
  has(await errorsOf({ params: { user: { choices: ["alice", "carol"], default: "bob" } } }), /user.*default/);
  has(await errorsOf({ params: { user: { choices: ["alice", "a b"], default: "alice" } } }), /user.*不合法/);
  has(await errorsOf({ params: { user: { int: [10, 5], default: 10 } } }), /user.*範圍/);
  has(await errorsOf({ params: { user: { date: ["2027-01-01", "2026-01-01"], default: "2027-01-01" } } }), /user.*範圍/);
  has(await errorsOf({ params: { user: { choices: ["alice"], int: [1, 2], default: "alice" } } }), /user.*只能/);
  has(await errorsOf({}, { "check.sh": 'echo "PASS s9 $P_user"\n' }), /s1.*check\.sh/);
});

test("值不能以減號開頭（會被指令當成選項）", async () => {
  has(await errorsOf({ params: { user: { choices: ["alice", "-o"], default: "alice" } } }), /user.*不合法/);
  assert.throws(() => shellPrelude({ user: "--help" }), /不合法/);
});

test("抽到不合法的值：直接丟錯，不會寫進任何地方", () => {
  assert.throws(() => drawParams({ d: { choices: ["/srv/my projects", "/srv/x"], default: "/srv/my projects" } }), /不合法/);
});
