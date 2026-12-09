// 題目的「可變數字」與題目格式檢查。
//
// lab.json 的 params 宣告每個可變的值，三種寫法擇一，都要給 default（固定練習用的值）：
//   "user":   { "choices": ["alice", "carol"], "default": "alice" }   從清單抽一個
//   "uid":    { "int": [2000, 2990], "step": 10, "default": 2000 }   整數範圍（step 可省略，預設 1）
//   "expire": { "date": ["2027-01-01", "2028-12-31"], "default": "2027-12-31" }   日期範圍
// 題目文字（scenario、task.text、steps 的 title／detail／hints）與 cloud-init 用 {{user}} 引用；
// check.sh 與 solution.sh 用 shell 變數 $P_user（執行前由後端加在腳本最前面）。
// 值只能用英數字與 . _ / : @ + -，且不能以 - 開頭（避免被指令當成選項）。
// cloud-init 裡引用時請加引號，寫成 '{{expire}}'：否則 2027-12-31 會被 YAML 讀成日期、yes／no 讀成真假值。
import fs from "node:fs/promises";
import path from "node:path";

const PH_RE = /\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g;
export const NAME_RE = /^[a-z][a-z0-9_]{0,30}$/;
export const VALUE_RE = /^[A-Za-z0-9/][A-Za-z0-9._/:@+-]{0,63}$/; // 會放進 shell 單引號與 YAML：不允許引號、空白，也不能以 - 開頭
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DAY = 86400000;
const KINDS = ["choices", "int", "date"];

const toDay = (s) => Date.parse(s + "T00:00:00Z") / DAY;
const fromDay = (d) => new Date(d * DAY).toISOString().slice(0, 10);
const pick = (n, rng) => Math.min(n - 1, Math.floor(rng() * n));

/** 抽值。random=false（固定練習）時一律用 default。回傳值都是字串。 */
export function drawParams(spec = {}, { random = false, rng = Math.random } = {}) {
  const out = {};
  for (const [k, p] of Object.entries(spec || {})) {
    if (!random) out[k] = String(p.default);
    else if (p.choices) out[k] = String(p.choices[pick(p.choices.length, rng)]);
    else if (p.int) {
      const step = p.step || 1;
      out[k] = String(p.int[0] + step * pick(Math.floor((p.int[1] - p.int[0]) / step) + 1, rng));
    } else if (p.date) {
      const [a, b] = p.date.map(toDay);
      out[k] = fromDay(a + pick(b - a + 1, rng));
    }
    // 最後一道關卡：題目沒跑格式檢查就上線時，不合法的值在這裡擋下，不會寫進紀錄檔或腳本
    if (!VALUE_RE.test(out[k] ?? "")) throw new Error(`題目的可變數字 ${k} 抽到不合法的值「${out[k]}」，請執行 node scripts/check-labs.js 修正題目`);
  }
  return out;
}

/** 把 {{名稱}} 換成值；不認得的名稱保留原樣（格式檢查會抓出來）。 */
export function renderText(str, params) {
  if (typeof str !== "string") return str;
  return str.replace(PH_RE, (m, k) => (Object.hasOwn(params, k) ? params[k] : m));
}

/** 題目裡所有給人看的文字都填好值（給頁面用；頁面也可以自己填）。 */
export function renderLabText(lab, params) {
  const r = (s) => renderText(s, params);
  return {
    ...lab,
    scenario: r(lab.scenario),
    task: lab.task ? { ...lab.task, text: r(lab.task.text) } : lab.task,
    steps: lab.steps.map((s) => ({ ...s, title: r(s.title), detail: r(s.detail), hints: s.hints.map(r) })),
  };
}

/** 驗收／解答腳本前面要加的變數宣告：P_名稱='值' */
export function shellPrelude(params) {
  let out = "";
  for (const [k, v] of Object.entries(params)) {
    if (!NAME_RE.test(k) || !VALUE_RE.test(v)) throw new Error(`不合法的可變數字：${k}=${v}`);
    out += `P_${k}='${v}'\n`;
  }
  return out;
}

// ---------- 格式檢查 ----------
const placeholders = (s) => [...String(s ?? "").matchAll(PH_RE)].map((m) => m[1]);
const shellVars = (s) => [...String(s ?? "").matchAll(/\$\{?P_([A-Za-z0-9_]+)/g)].map((m) => m[1]);
const nonEmpty = (x) => typeof x === "string" && x.trim().length > 0;
async function readOrNull(f) {
  try {
    return await fs.readFile(f, "utf8");
  } catch {
    return null;
  }
}

function checkParam(k, p, errs) {
  const e = (m) => errs.push(`params.${k}：${m}`);
  if (!NAME_RE.test(k)) e("名稱只能用小寫英文、數字、底線，且英文開頭");
  if (!p || typeof p !== "object") return e("要是物件");
  const kinds = KINDS.filter((x) => x in p);
  if (kinds.length !== 1) return e(`只能有 choices、int、date 其中一種（目前：${kinds.join("、") || "沒有"}）`);
  if (!("default" in p)) return e("缺少 default（固定練習用的值）");
  const d = String(p.default);
  if (p.choices) {
    if (!Array.isArray(p.choices) || p.choices.length < 2) return e("choices 至少要 2 個選項");
    const bad = p.choices.filter((c) => !VALUE_RE.test(String(c)));
    if (bad.length) return e(`有不合法的值（不能有空白或引號）：${bad.join("、")}`);
    if (new Set(p.choices).size !== p.choices.length) e("choices 有重複的選項");
    if (!p.choices.map(String).includes(d)) e(`default「${d}」不在 choices 裡`);
  } else if (p.int) {
    const [a, b] = p.int;
    const step = p.step ?? 1;
    if (!Number.isInteger(a) || !Number.isInteger(b) || a >= b) return e("int 範圍要是 [小, 大] 兩個整數");
    if (!Number.isInteger(step) || step < 1) return e("step 要是正整數");
    const n = Number(d);
    if (!Number.isInteger(n) || n < a || n > b || (n - a) % step) e(`default「${d}」不在範圍或步進上`);
  } else if (p.date) {
    const [a, b] = p.date;
    if (!DATE_RE.test(a) || !DATE_RE.test(b) || Number.isNaN(toDay(a)) || Number.isNaN(toDay(b)) || a >= b) return e("date 範圍要是 [早, 晚] 兩個 YYYY-MM-DD 日期");
    if (!DATE_RE.test(d) || d < a || d > b) e(`default「${d}」不在日期範圍內`);
  }
}

// 練習磁碟每顆 100M～4G
const sizeOk = (d) => {
  const m = String(d).match(/^(\d+)([MG])$/i);
  const mb = m ? Number(m[1]) * (m[2].toUpperCase() === "G" ? 1024 : 1) : 0;
  return mb >= 100 && mb <= 4096;
};

/**
 * 檢查一題的格式。回傳錯誤訊息陣列（空陣列＝通過）。
 * @param {object} lab lab.json 內容
 * @param {{dir:string, competencyIds?:string[]}} opts dir：題目資料夾；competencyIds：考試範圍（lfcs.js）的能力編號
 */
export async function validateLab(lab, { dir, competencyIds } = {}) {
  const errs = [];
  const e = (m) => errs.push(m);
  for (const k of ["title", "exam", "domain", "competency", "scenario"]) if (!nonEmpty(lab[k])) e(`缺少 ${k}`);
  // 暖身題（warmup: true）不屬於任何一項能力，入口頁另外放在最上方
  if (lab.warmup !== undefined && typeof lab.warmup !== "boolean") e("warmup 要是 true 或 false");
  if (lab.warmup === true) {
    if (lab.competencyId !== undefined) e("暖身題不要寫 competencyId");
  } else if (!/^[ONSEU][1-8]$/.test(lab.competencyId ?? "") || (competencyIds && !competencyIds.includes(lab.competencyId)))
    e(`competencyId「${lab.competencyId}」不是考試範圍（public/assets/js/lfcs.js）裡的能力編號`);
  if (!(Number.isFinite(lab.minutes) && lab.minutes > 0)) e("minutes 要是正數");
  if (!lab.task || !nonEmpty(lab.task.host) || !nonEmpty(lab.task.text)) e("task 要有 host 與 text");

  const vms = Array.isArray(lab.vms) ? lab.vms : [];
  if (!vms.length) e("vms 至少要 1 台");
  const names = new Set();
  const cloudInits = [];
  for (const [i, v] of vms.entries()) {
    const at = `vms[${i}]`;
    if (!/^[a-z0-9]{1,12}$/.test(v.name ?? "")) e(`${at}.name 只能用小寫英文與數字，最多 12 字`);
    if (names.has(v.name)) e(`${at}.name「${v.name}」重複`);
    names.add(v.name);
    if (!/^(\d{2}\.\d{2}|fedora)$/.test(v.image ?? "")) e(`${at}.image 只能是 Ubuntu 版本（例如 24.04）或 fedora`);
    if (v.disks !== undefined && !(Array.isArray(v.disks) && v.disks.length >= 1 && v.disks.length <= 4 && v.disks.every((d) => /^\d+[MG]$/i.test(d) && sizeOk(d))))
      e(`${at}.disks 要是 1～4 個容量，例如 ["1G","1G"]，每顆 100M～4G`);
    if (v.nics !== undefined && !(Number.isInteger(v.nics) && v.nics >= 1 && v.nics <= 3)) e(`${at}.nics 要是 1～3 的整數`);
    if (!(Number.isInteger(v.cpus) && v.cpus >= 1)) e(`${at}.cpus 要是正整數`);
    if (!/^\d+(\.\d+)?[MG]$/i.test(v.memory ?? "")) e(`${at}.memory 格式要像 1G 或 512M`);
    if (!/^\d+[MG]$/i.test(v.disk ?? "")) e(`${at}.disk 格式要像 5G`);
    if (!nonEmpty(v.cloudInit)) e(`${at}.cloudInit 缺少`);
    else {
      const c = dir ? await readOrNull(path.join(dir, v.cloudInit)) : "";
      if (c === null) e(`${at}.cloudInit：找不到 ${v.cloudInit}`);
      else cloudInits.push([v.cloudInit, c]);
    }
  }
  for (const k of ["terminal", "verifyOn"]) if (lab[k] !== undefined && !names.has(lab[k])) e(`${k}「${lab[k]}」不是 vms 裡的機器`);
  // 多台主機時各台的驗收／解答腳本：{ 機器名稱: 檔名 }；沒寫＝verifyOn（或第一台）跑 check.sh／solution.sh
  const scriptMap = (k, fallback) => {
    const m = lab[k];
    if (m === undefined) return { [lab.verifyOn || vms[0]?.name]: fallback };
    if (!m || typeof m !== "object" || Array.isArray(m) || !Object.keys(m).length) {
      e(`${k} 要是 { "機器名稱": "腳本檔名" }`);
      return {};
    }
    for (const [n, f] of Object.entries(m)) {
      if (!names.has(n)) e(`${k}.${n} 不是 vms 裡的機器`);
      if (!/^[a-z0-9][a-z0-9._-]*\.sh$/.test(f)) e(`${k}.${n} 的檔名「${f}」不合法（小寫英文、數字，.sh 結尾）`);
    }
    return m;
  };
  const checkFiles = [...new Set(Object.values(scriptMap("checks", "check.sh")))];
  const solutionFiles = [...new Set(Object.values(scriptMap("solutions", "solution.sh")))];

  const steps = Array.isArray(lab.steps) ? lab.steps : [];
  if (!steps.length) e("steps 至少要 1 步");
  const ids = new Set();
  for (const [i, s] of steps.entries()) {
    const at = `steps[${i}]`;
    if (!/^[a-z0-9-]{1,20}$/.test(s.id ?? "")) e(`${at}.id 只能用小寫英文、數字、減號`);
    if (ids.has(s.id)) e(`${at}.id「${s.id}」重複`);
    ids.add(s.id);
    if (!nonEmpty(s.title) || !nonEmpty(s.detail)) e(`${at} 要有 title 與 detail`);
    if (!Array.isArray(s.hints) || s.hints.length !== 3 || !s.hints.every(nonEmpty)) e(`${at}.hints 要剛好 3 層（方向、指令、完整解答）`);
    if (s.afterReboot !== undefined && typeof s.afterReboot !== "boolean") e(`${at}.afterReboot 要是 true 或 false`);
  }

  // 可變數字
  const spec = lab.params ?? {};
  if (typeof spec !== "object" || Array.isArray(spec)) e("params 要是物件");
  else for (const [k, p] of Object.entries(spec)) checkParam(k, p, errs);
  const declared = new Set(Object.keys(spec || {}));
  const used = new Set();
  const texts = [
    ["scenario", lab.scenario],
    ["task.text", lab.task?.text],
    ...steps.flatMap((s, i) => [[`steps[${i}]`, s.title], [`steps[${i}]`, s.detail], ...(s.hints || []).map((h) => [`steps[${i}].hints`, h])]),
    ...cloudInits,
  ];
  for (const [where, s] of texts)
    for (const k of placeholders(s)) {
      used.add(k);
      if (!declared.has(k)) e(`${where} 用了 {{${k}}}，但 params 沒有宣告`);
    }

  // 驗收與解答腳本
  if (dir) {
    const checkBodies = [];
    for (const f of [...checkFiles, ...solutionFiles.filter((x) => !checkFiles.includes(x))]) {
      const isCheck = checkFiles.includes(f);
      const body = await readOrNull(path.join(dir, f));
      if (body === null) {
        e(`找不到 ${f}${isCheck ? "" : "（標準解答，自動測試用）"}`);
        continue;
      }
      if (placeholders(body).length) e(`${f} 不能用 {{ }}，請改用 $P_名稱`);
      for (const k of shellVars(body)) {
        used.add(k);
        if (!declared.has(k)) e(`${f} 用了 $P_${k}，但 params 沒有宣告`);
      }
      if (isCheck) checkBodies.push(body);
    }
    if (checkBodies.length === checkFiles.length)
      for (const id of ids) if (!checkBodies.some((b) => new RegExp(`\\b${id}\\b`).test(b))) e(`步驟 ${id} 在驗收腳本（${checkFiles.join("、")}）裡沒有對應的驗收`);
  }
  for (const k of declared) if (!used.has(k)) e(`params.${k} 宣告了但沒有用到`);
  return errs;
}

/** 檢查 root/labs（或指定的 labsRoot）底下所有題目。回傳 [{ id, errors }] */
export async function checkAllLabs(root, labsRoot = path.join(root, "labs")) {
  // 考試範圍在 public/assets/js/lfcs.js（首頁、題目練習、學習筆記共用）；基礎篇 B1～B6 沒有題目，不算在內
  const scope = (await readOrNull(path.join(root, "public/assets/js/lfcs.js"))) || "";
  const competencyIds = [...scope.matchAll(/\["([ONSEU][1-8])",/g)].map((m) => m[1]);
  const dirs = (await fs.readdir(labsRoot, { withFileTypes: true })).filter((d) => d.isDirectory());
  const out = [];
  for (const d of dirs) {
    const dir = path.join(labsRoot, d.name);
    let lab;
    try {
      lab = JSON.parse(await fs.readFile(path.join(dir, "lab.json"), "utf8"));
    } catch (err) {
      out.push({ id: d.name, errors: [`lab.json 讀不到或不是合法 JSON：${err.message}`] });
      continue;
    }
    const errors = /^[a-z0-9-]{1,40}$/.test(d.name) ? [] : ["資料夾名稱只能用小寫英文、數字、減號，最多 40 字"];
    errors.push(...(await validateLab(lab, { dir, competencyIds })));
    // 練習機名稱是 lpvm-<使用者代號 8 碼>-<題目代號>-<機器名稱>，drivers/multipass.js 只接受 lpvm- 後面最多 50 字
    for (const v of Array.isArray(lab.vms) ? lab.vms : [])
      if (typeof v.name === "string" && d.name.length + 1 + v.name.length > 41) errors.push(`資料夾名稱加機器名稱「${v.name}」太長（合計不能超過 40 字），練習機名稱會超過上限`);
    out.push({ id: d.name, errors });
  }
  return out;
}
