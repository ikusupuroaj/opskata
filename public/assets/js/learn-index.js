// 基礎學習清單頁：基礎篇＋五大領域，每個區塊可展開收合；已寫好的筆記放連結，旁邊有「讀完了」勾選框讓使用者自己確認。
// 展開狀態與勾選都只存在這個瀏覽器。
"use strict";

document.addEventListener("DOMContentLoaded", () => {
  const L = window.LFCS;
  const root = document.getElementById("learn-groups");
  const OPEN_KEY = "lp.learn.open.v1";
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  };
  const loadOpen = () => {
    try { return JSON.parse(localStorage.getItem(OPEN_KEY) || "null"); } catch { return null; }
  };
  const saveOpen = () => {
    const open = [...root.querySelectorAll("details.fold")].filter((d) => d.open).map((d) => d.dataset.key);
    try { localStorage.setItem(OPEN_KEY, JSON.stringify(open)); } catch { /* 存不了就算了 */ }
  };

  const groups = [
    { key: "basics", name: "基礎篇", note: "LFCS 沒有單獨列，但每一題都會用到；建議先讀", items: L.BASICS },
    ...L.DOMAINS.map((d) => ({ key: d.id || d.name, name: d.name, note: `${d.en}・考試權重 ${d.weight}%`, items: d.comps })),
  ];
  const saved = loadOpen();
  const counters = [];

  function refresh() {
    const checked = L.checkedAll();
    for (const c of counters) c.update(checked);
    const written = L.all().filter((c) => L.hasNote(c.id));
    const n = written.filter((c) => checked[c.id]).length;
    document.getElementById("read-count").textContent = `已確認讀完 ${n}／${written.length} 份（共規劃 ${L.all().length} 份）`;
    document.getElementById("read-progress").hidden = false;
  }

  groups.forEach((g, gi) => {
    const det = el("details", "fold");
    det.dataset.key = g.key;
    // 第一次來：只展開基礎篇；之後照上次的展開狀態
    det.open = saved ? saved.includes(g.key) : gi === 0;
    det.addEventListener("toggle", saveOpen);

    const sum = el("summary", "fold__head");
    const title = el("span", "fold__title");
    title.append(el("span", "fold__name", g.name), el("span", "fold__note", g.note));
    const count = el("span", "fold__count");
    sum.append(title, count);
    const ready = g.items.filter(([id]) => L.hasNote(id));
    counters.push({
      update(checked) {
        const done = ready.filter(([id]) => checked[id]).length;
        count.textContent = ready.length ? `讀完 ${done}／${ready.length}` : "撰寫中";
        count.classList.toggle("fold__count--done", ready.length > 0 && done === ready.length);
      },
    });

    const list = el("ul", "learn-list");
    for (const [id, zh, en] of g.items) {
      const has = L.hasNote(id);
      const li = el("li", `learn-item${has ? " learn-item--ready" : ""}`);
      const body = el("span", "learn-item__body");
      if (has) {
        const a = el("a", null, zh);
        a.href = `${id}.html`;
        body.append(a);
      } else {
        body.append(el("span", null, zh));
      }
      body.append(el("span", "learn-item__en", en));
      li.append(el("span", "learn-item__id", id), body);
      if (has) {
        const lab = el("label", "learn-item__check");
        const box = document.createElement("input");
        box.type = "checkbox";
        box.checked = Boolean(L.checkedAll()[id]);
        box.setAttribute("aria-label", `${id} ${zh}：我讀完了`);
        box.addEventListener("change", () => {
          L.setChecked(id, box.checked);
          refresh();
        });
        lab.append(box, el("span", null, "讀完了"));
        li.append(lab);
      } else {
        li.append(el("span", "learn-item__state", "撰寫中"));
      }
      list.append(li);
    }
    det.append(sum, list);
    root.append(det);
  });

  const tools = document.getElementById("fold-tools");
  if (tools) {
    tools.hidden = false;
    document.getElementById("fold-open").addEventListener("click", () => { root.querySelectorAll("details.fold").forEach((d) => { d.open = true; }); });
    document.getElementById("fold-close").addEventListener("click", () => { root.querySelectorAll("details.fold").forEach((d) => { d.open = false; }); });
  }
  refresh();
});
