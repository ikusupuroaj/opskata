// LFCS 考試範圍與學習筆記清單：首頁、題目練習、基礎學習、模擬考試共用。
"use strict";

window.LFCS = (() => {
  // 官方領域、權重與能力項目（LFOSSA LFCS 考試頁，2026-12-03 查證；課綱 2023-05-11 起生效）
  // 每項能力：[編號, 中文說明, 官方英文原文]。題目用 lab.json 的 competencyId 對上編號，學習筆記是 learn/<編號>.html。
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

  // 基礎篇：LFCS 沒有單獨列，但每一題都會用到的前置知識（沒有對應題目）
  const BASICS = [
    ["B1", "命令列與說明文件", "man、--help、apropos：考場唯一能查的資料"],
    ["B2", "檔案、目錄與 find", "路徑、複製搬移、連結、依條件找檔案"],
    ["B3", "權限與擁有者", "rwx、數字權限、chown、umask、特殊權限"],
    ["B4", "文字處理與管線", "grep、sed、awk、正規表示法、重導向"],
    ["B5", "vim 編輯器", "考場上改設定檔的主要工具"],
    ["B6", "shell script 與打包壓縮", "變數、條件、迴圈；tar、gzip、xz"],
  ];

  // 已寫好的學習筆記（learn/<編號>.html）。還沒寫的頁面在清單上顯示「撰寫中」，其他頁面不放連結。
  const NOTES = new Set(["B1", "B2", "B3", "B4", "B5", "B6", "S1", "N1", "S2", "S3", "S4", "S5", "S6", "S7", "U1", "U2", "U3", "U4", "U5", "N2", "N3", "N4", "N5", "N6", "N7", "N8", "O1", "O2", "O3", "O4", "O5", "O6", "O7", "O8", "E1", "E2", "E3", "E4", "E5", "E6"]);

  const all = () => [
    ...BASICS.map(([id, zh, en]) => ({ id, zh, en, domain: "基礎篇" })),
    ...DOMAINS.flatMap((d) => d.comps.map(([id, zh, en]) => ({ id, zh, en, domain: d.name }))),
  ];
  const find = (id) => all().find((c) => c.id === id) || null;
  const hasNote = (id) => NOTES.has(id);

  // 讀完確認：使用者在基礎學習清單上自己打勾（2026-12-10 起取代「讀到最後自動記成已讀」），只存在這個瀏覽器
  const CHECK_KEY = "lp.check.v1";
  function checkedAll() {
    try {
      const v = JSON.parse(localStorage.getItem(CHECK_KEY) || "{}");
      return v && typeof v === "object" && !Array.isArray(v) ? v : {};
    } catch {
      return {};
    }
  }
  function setChecked(id, on) {
    const all = checkedAll();
    if (on) all[id] = new Date().toISOString();
    else delete all[id];
    try { localStorage.setItem(CHECK_KEY, JSON.stringify(all)); } catch { /* 存不了就算了 */ }
  }

  return { DOMAINS, BASICS, all, find, hasNote, checkedAll, setChecked };
})();
