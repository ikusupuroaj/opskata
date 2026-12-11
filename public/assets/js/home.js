// 首頁：在三個入口卡片上顯示這個瀏覽器的學習與練習進度（沒有紀錄時維持原本的說明文字）。
"use strict";

document.addEventListener("DOMContentLoaded", async () => {
  const L = window.LFCS;
  const written = L.all().filter((c) => L.hasNote(c.id));
  const read = written.filter((c) => L.checkedAll()[c.id]).length;
  const learn = document.getElementById("path-learn");
  if (learn) learn.textContent = `已寫好 ${written.length} 份筆記${read ? `，你確認讀完 ${read} 份` : ""}${written.length < L.all().length ? "（陸續增加中）" : ""}`;

  let labs = [];
  try {
    const r = await fetch("api/labs");
    if (r.ok) labs = await r.json();
  } catch {
    return; // 後端沒開時維持原本的說明
  }
  const real = labs.filter((l) => !l.warmup && l.exam === "LFCS");
  const prog = window.LabProgress ? window.LabProgress.all() : {};
  const done = real.filter((l) => prog[l.id]?.doneAt).length;
  const practice = document.getElementById("path-practice");
  if (practice && real.length) practice.textContent = `共 ${real.length} 題${done ? `，你完成了 ${done} 題` : "，每項能力至少一題"}`;
});
