// 題目練習頁：LFCS 五大領域、34 項能力，列出練習題與進度；每項能力連到它的學習筆記。
// 考試範圍資料在 lfcs.js（首頁、學習筆記共用）。
"use strict";

const $ = (id) => document.getElementById(id);

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
}

async function render() {
  const grid = document.getElementById("domain-grid");
  let labs = [];
  try {
    const r = await fetch("api/labs");
    if (r.ok) labs = await r.json();
  } catch {
    /* 後端沒開時仍顯示考試範圍 */
  }
  const DOMAINS = window.LFCS.DOMAINS;
  const prog = window.LabProgress ? window.LabProgress.all() : {};

  // 暖身題：放在最上方，做過就改成小一點的提醒
  const warm = labs.find((l) => l.warmup);
  if (warm) {
    $("warmup").hidden = false;
    $("warmup-go").href = `lab.html?id=${encodeURIComponent(warm.id)}`;
    if (prog[warm.id]?.doneAt) {
      $("warmup").classList.add("warmup--done");
      $("warmup-title").textContent = "暖身題已完成";
      $("warmup-go").lastChild.textContent = "再做一次暖身";
    }
  }

  // 進度總覽（不含暖身題）
  const real = labs.filter((l) => !l.warmup && l.exam === "LFCS");
  if (real.length) {
    const done = real.filter((l) => prog[l.id]?.doneAt).length;
    $("progress-count").textContent = `已完成 ${done}／${real.length} 題`;
    $("progress").hidden = false;
    $("progress-clear").addEventListener("click", () => {
      if (!confirm("清除這個瀏覽器裡的所有練習進度？清除後無法復原。")) return;
      window.LabProgress.clear();
      location.reload();
    });
  }

  // 五大領域各是一個可展開收合的區塊；展開狀態記在這個瀏覽器（第一次來全部收合，只看各領域的完成數）
  const OPEN_KEY = "lp.practice.open.v1";
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(OPEN_KEY) || "null"); } catch { /* 沒有就用預設 */ }
  const saveOpen = () => {
    const open = [...grid.querySelectorAll("details.fold")].filter((x) => x.open).map((x) => x.dataset.key);
    try { localStorage.setItem(OPEN_KEY, JSON.stringify(open)); } catch { /* 存不了就算了 */ }
  };
  for (const d of DOMAINS) {
    const card = el("details", "fold domain");
    card.dataset.key = d.name;
    card.open = saved ? saved.includes(d.name) : false;
    card.addEventListener("toggle", saveOpen);
    const top = el("summary", "fold__head domain__top");
    const names = el("span", "fold__title");
    names.append(el("span", "fold__name domain__name", d.name), el("span", "fold__note domain__en", `${d.en}・考試權重 ${d.weight}%`));
    const domLabs = labs.filter((l) => l.exam === "LFCS" && !l.warmup && d.comps.some(([cid]) => cid === l.competencyId));
    const domDone = domLabs.filter((l) => prog[l.id]?.doneAt).length;
    const cnt = el("span", `fold__count${domLabs.length && domDone === domLabs.length ? " fold__count--done" : ""}`, `完成 ${domDone}／${domLabs.length} 題`);
    top.append(names, cnt);

    const list = el("ul", "comp");
    for (const [id, zh, en] of d.comps) {
      const mine = labs.filter((l) => l.exam === "LFCS" && l.competencyId === id);
      const li = el("li", `comp__item ${mine.length ? "comp__item--ready" : "comp__item--planned"}`);
      const label = el("span", "comp__label");
      label.append(el("span", "comp__name", zh), el("span", "comp__en", en));
      li.append(label);
      if (window.LFCS.hasNote(id)) {
        const n = el("a", "comp__note", "學習筆記");
        n.href = `learn/${id}.html`;
        li.append(n);
      }
      if (mine.length) {
        for (const lab of mine) {
          const a = el("a", "comp__go");
          a.href = `lab.html?id=${encodeURIComponent(lab.id)}`;
          a.append(el("span", "icon icon--play"), document.createTextNode(`${lab.title}（約 ${lab.minutes} 分鐘）`));
          li.append(a);
          const p = prog[lab.id];
          if (p?.doneAt) li.append(el("span", "comp__done", "已完成"));
          else if (p?.best) li.append(el("span", "comp__tried", `最佳 ${p.best.passed}／${p.best.total} 步`));
        }
      } else {
        li.append(el("span", "comp__state", "尚無練習題")); // 題庫目前每項都有；留著給之後新增能力項目時用
      }
      list.append(li);
    }
    const inner = el("div", "fold__body");
    inner.append(list);
    card.append(top, inner);
    grid.append(card);
  }
}

document.addEventListener("DOMContentLoaded", () => {
  render();
  const all = (open) => () => document.querySelectorAll("#domain-grid details.fold").forEach((x) => { x.open = open; });
  document.getElementById("fold-open").addEventListener("click", all(true));
  document.getElementById("fold-close").addEventListener("click", all(false));
});
