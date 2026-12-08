// 入口頁：LFCS 五大領域、34 項能力，標出已有練習的項目。
"use strict";

// 官方領域、權重與能力項目（LFOSSA LFCS 考試頁，2026-12-03 查證；課綱 2023-05-11 起生效）
// 每項能力：[編號, 中文說明, 官方英文原文]。題目用 lab.json 的 competencyId 對上編號。
const DOMAINS = [
  {
    name: "維運部署", en: "Operations Deployment", weight: 25, comps: [
      ["O1", "核心參數（持久與非持久）", "Configure kernel parameters, persistent and non-persistent"],
      ["O2", "程序與服務的診斷與排錯", "Diagnose, identify, manage, and troubleshoot processes and services"],
      ["O3", "排程工作", "Manage or schedule jobs for executing commands"],
      ["O4", "套件與套件庫", "Search for, install, validate, and maintain software packages or repositories"],
      ["O5", "從硬體、系統或檔案系統故障復原", "Recover from hardware, operating system, or filesystem failures"],
      ["O6", "管理虛擬機（libvirt）", "Manage Virtual Machines (libvirt)"],
      ["O7", "容器引擎與容器管理", "Configure container engines, create and manage containers"],
      ["O8", "SELinux 強制存取控制", "Create and enforce MAC using SELinux"],
    ],
  },
  {
    name: "網路", en: "Networking", weight: 25, comps: [
      ["N1", "IPv4／IPv6 與主機名稱解析", "Configure IPv4 and IPv6 networking and hostname resolution"],
      ["N2", "時間同步", "Set and synchronize system time using time servers"],
      ["N3", "網路監控與排錯", "Monitor and troubleshoot networking"],
      ["N4", "OpenSSH 伺服器與用戶端", "Configure the OpenSSH server and client"],
      ["N5", "封包過濾、埠轉址與 NAT", "Configure packet filtering, port redirection, and NAT"],
      ["N6", "靜態路由", "Configure static routing"],
      ["N7", "bridge 與 bonding", "Configure bridge and bonding devices"],
      ["N8", "反向代理與負載平衡", "Implement reverse proxies and load balancers"],
    ],
  },
  {
    name: "儲存", en: "Storage", weight: 20, comps: [
      ["S1", "LVM", "Configure and manage LVM storage"],
      ["S2", "虛擬檔案系統", "Manage and configure the virtual file system"],
      ["S3", "檔案系統建立、管理與排錯", "Create, manage, and troubleshoot filesystems"],
      ["S4", "遠端檔案系統與網路區塊裝置", "Use remote filesystems and network block devices"],
      ["S5", "swap", "Configure and manage swap space"],
      ["S6", "自動掛載（automounter）", "Configure filesystem automounters"],
      ["S7", "儲存效能監控", "Monitor storage performance"],
    ],
  },
  {
    name: "基本指令", en: "Essential Commands", weight: 20, comps: [
      ["E1", "Git 基本操作", "Basic Git Operations"],
      ["E2", "建立、設定與排錯服務", "Create, configure, and troubleshoot services"],
      ["E3", "系統效能與服務監控排錯", "Monitor and troubleshoot system performance and services"],
      ["E4", "應用程式與服務的資源限制", "Determine application and service specific constraints"],
      ["E5", "磁碟空間排錯", "Troubleshoot diskspace issues"],
      ["E6", "SSL 憑證", "Work with SSL certificates"],
    ],
  },
  {
    name: "使用者與群組", en: "Users and Groups", weight: 10, comps: [
      ["U1", "本機帳號與群組", "Create and manage local user and group accounts"],
      ["U2", "個人與系統環境設定檔", "Manage personal and system-wide environment profiles"],
      ["U3", "使用者資源限制", "Configure user resource limits"],
      ["U4", "ACL", "Configure and manage ACLs"],
      ["U5", "使用 LDAP 帳號與群組", "Configure the system to use LDAP user and group accounts"],
    ],
  },
];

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
  const maxWeight = Math.max(...DOMAINS.map((d) => d.weight));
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

  for (const d of DOMAINS) {
    const card = el("article", "domain");
    const top = el("div", "domain__top");
    const names = el("div");
    names.append(el("h3", "domain__name", d.name), el("p", "domain__en", d.en));
    top.append(names, el("p", "domain__weight", `${d.weight}%`));
    const bar = el("div", "domain__bar");
    const fill = el("div", "domain__fill");
    fill.style.setProperty("--w", `${(d.weight / maxWeight) * 100}%`);
    bar.append(fill);
    bar.setAttribute("role", "img");
    bar.setAttribute("aria-label", `考試權重 ${d.weight}%`);

    const list = el("ul", "comp");
    for (const [id, zh, en] of d.comps) {
      const mine = labs.filter((l) => l.exam === "LFCS" && l.competencyId === id);
      const li = el("li", `comp__item ${mine.length ? "comp__item--ready" : "comp__item--planned"}`);
      const label = el("span", "comp__label");
      label.append(el("span", "comp__name", zh), el("span", "comp__en", en));
      li.append(label);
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
    card.append(top, bar, list);
    grid.append(card);
  }
}

document.addEventListener("DOMContentLoaded", render);
