// 基礎學習清單頁：基礎篇＋五大領域，已寫好的筆記放連結，讀過的標「已讀」。
"use strict";

document.addEventListener("DOMContentLoaded", () => {
  const L = window.LFCS;
  const root = document.getElementById("learn-groups");
  const read = L.readAll();
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  };

  const groups = [
    { name: "基礎篇", note: "LFCS 沒有單獨列，但每一題都會用到；建議先讀", items: L.BASICS },
    ...L.DOMAINS.map((d) => ({ name: d.name, note: `${d.en}・考試權重 ${d.weight}%`, items: d.comps })),
  ];
  for (const g of groups) {
    const sec = el("section", "section");
    const head = el("div", "section__head");
    head.append(el("h2", "section__title", g.name), el("p", "section__note", g.note));
    const list = el("ul", "learn-list");
    for (const [id, zh, en] of g.items) {
      const ready = L.hasNote(id);
      const li = el("li", `learn-item${ready ? " learn-item--ready" : ""}`);
      const body = el("span", "learn-item__body");
      if (ready) {
        const a = el("a", null, zh);
        a.href = `${id}.html`;
        body.append(a);
      } else {
        body.append(el("span", null, zh));
      }
      body.append(el("span", "learn-item__en", en));
      li.append(el("span", "learn-item__id", id), body);
      if (ready && read[id]) li.append(el("span", "learn-item__read", "已讀"));
      else if (!ready) li.append(el("span", "learn-item__state", "撰寫中"));
      list.append(li);
    }
    sec.append(head, list);
    root.append(sec);
  }

  const written = L.all().filter((c) => L.hasNote(c.id));
  const n = written.filter((c) => read[c.id]).length;
  document.getElementById("read-count").textContent = `已讀 ${n}／${written.length} 份（共規劃 ${L.all().length} 份）`;
  document.getElementById("read-progress").hidden = false;
});
