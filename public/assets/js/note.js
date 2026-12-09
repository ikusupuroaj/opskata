// 學習筆記單頁（learn/<編號>.html）共用：本頁目錄、相關練習題、上一篇／下一篇、已讀紀錄。
// 筆記內容寫在 HTML 裡（<article class="note" data-comp="S1">）；這支只補上會隨題庫變動的部分。
"use strict";

document.addEventListener("DOMContentLoaded", async () => {
  const L = window.LFCS;
  const note = document.querySelector("article.note");
  if (!note || !L) return;
  const id = note.dataset.comp;
  const me = L.find(id);
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  };

  // 本頁目錄：取有 id 的 h2
  const toc = document.getElementById("note-toc");
  if (toc) {
    toc.append(el("p", "note-toc__head", "本頁目錄"));
    for (const h of note.querySelectorAll("h2[id]")) {
      const a = el("a", null, h.textContent);
      a.href = `#${h.id}`;
      toc.append(a);
    }
  }

  // 上一篇／下一篇：只在已寫好的筆記之間跳
  const ready = L.all().filter((c) => L.hasNote(c.id));
  const i = ready.findIndex((c) => c.id === id);
  const nav = document.getElementById("note-next");
  if (nav && i >= 0) {
    const link = (c, label) => {
      const a = el("a", "comp__go", `${label}：${c.id} ${c.zh}`);
      a.href = `${c.id}.html`;
      return a;
    };
    nav.append(i > 0 ? link(ready[i - 1], "上一篇") : el("span"));
    nav.append(i < ready.length - 1 ? link(ready[i + 1], "下一篇") : el("span"));
  }

  // 讀到「去練習」那一段就記成已讀（只存在這個瀏覽器）
  const end = document.getElementById("practice");
  if (end && "IntersectionObserver" in window) {
    const io = new IntersectionObserver((es) => {
      if (es.some((e) => e.isIntersecting)) {
        L.markRead(id);
        io.disconnect();
      }
    });
    io.observe(end);
  }

  // 相關練習題：同能力代號的題目；基礎篇沒有自己的題目，改列 data-related 指定的能力的題目
  const box = document.getElementById("related");
  if (!box) return;
  const want = (note.dataset.related || id).split(",").map((s) => s.trim()).filter(Boolean);
  let labs = [];
  try {
    const r = await fetch("../api/labs");
    if (r.ok) labs = await r.json();
  } catch {
    /* 後端沒開時只顯示說明 */
  }
  const mine = labs.filter((l) => l.exam === "LFCS" && want.includes(l.competencyId));
  const prog = window.LabProgress ? window.LabProgress.all() : {};
  if (!mine.length) {
    box.append(el("p", "related__meta", labs.length ? "這一項還沒有對應的練習題。" : "目前連不到練習網站後端，暫時列不出練習題。"));
  }
  for (const lab of mine) {
    const item = el("div", "related__item");
    const text = el("div");
    const c = L.find(lab.competencyId);
    const p = prog[lab.id];
    const state = p?.doneAt ? "・已完成" : p?.best ? `・最佳 ${p.best.passed}／${p.best.total} 步` : "";
    text.append(el("p", "related__title", lab.title), el("p", "related__meta", `${c ? `${c.id} ${c.zh}・` : ""}約 ${lab.minutes} 分鐘${lab.vmCount > 1 ? `・${lab.vmCount} 台練習機` : ""}${state}`));
    const go = el("a", "btn btn--primary");
    go.href = `../lab.html?id=${encodeURIComponent(lab.id)}`;
    go.append(el("span", "icon icon--play"), document.createTextNode("去練習"));
    item.append(text, go);
    box.append(item);
  }
  if (me && document.title.indexOf(me.zh) < 0) document.title = `${me.id} ${me.zh}｜基礎學習｜opskata 維運修煉場`;
});
