# opskata 維運修煉場

**Real Systems. Real Skills.／真實系統，實戰驗證。**

架在自己 Ubuntu 主機上的 Linux 系統管理實機練習平台，照「先學、再練、最後考」三步走。

先讀每項能力的學習筆記。接著選一道題目，系統會自動開出一台真的 Linux 虛擬機，題目需要的故障或情境已經預先埋好。你在瀏覽器裡的終端機動手解題，按「驗證」就自動批改。最後照實考規則考一次模擬考試。

**沒用過 Linux？請先看 [新手指南](docs/GETTING_STARTED.md)**：從準備一台舊電腦、安裝 Ubuntu Server 到做完第一題，一步一步講，名詞都有白話說明。

> kata（型）：武術裡反覆練到變成直覺的一套動作。opskata 就是維運工程師的「型」。

![練習頁：左邊是題目與步驟，右邊是練習機的終端機，按「驗證」逐步批改](docs/images/lab.png)

<details>
<summary>首頁、學習筆記、題目練習</summary>

![首頁：基礎學習、題目練習、模擬考試、闖關挑戰四個入口](docs/images/home.png)

![學習筆記：每項能力一份，附圖解（這張是 LVM 的分層圖）](docs/images/learn.png)

![題目練習：依 LFCS 五大領域列出 34 項能力的練習題（各領域可展開收合），每項能力旁邊有學習筆記連結](docs/images/portal.png)

</details>

## 適合誰、要準備什麼

免費開源（MIT 授權）。你需要一台專門給它用的 Ubuntu Server 電腦（雲端主機或虛擬機也行），再用平常那台電腦的瀏覽器連過去做題。**把 Ubuntu Server 裝在實體電腦上會清空那台電腦原本的資料**，請先備份，或用一台不要的電腦。

安裝程式會自動裝 Multipass（開練習機用）和 Node.js（網站後端用）；主機沒有防火牆指令 nft 時也會補裝。預設只有主機自己連得到網站，練習機只能連外網，碰不到主機和你家的區域網路。

## 特色

學習筆記共 40 份：LFCS 的 34 項能力各一份，另有 6 份基礎篇。每份寫考什麼、觀念與圖解、常用指令、可以照著打的步驟、怎麼讓設定撐過重開機，以及考場上該查哪個 man。內容以 Ubuntu 為主，附 RHEL 系的差異。筆記裡的指令都在 Ubuntu 測試機上跑過，RHEL 差異則在 Fedora 測試機上實測。

練習用的是真的虛擬機，不是模擬器。修壞掉的檔案系統、從開機選單救回 root 密碼、設定網路與防火牆、管理 LVM、建立 libvirt 虛擬機，全都在真的 Ubuntu 或 Fedora 上操作。題庫對應 Linux Foundation LFCS 認證的 34 項能力，每項至少一題，另有暖身題。使用者名稱、路徑、IP、大小每次隨機抽，重練時數字不一樣，背答案沒有用。

批改是一步一步分開判斷。卡住時可以依序看三層提示：方向、指令、完整做法。需要重開機的題目，系統會自己重開再檢查。

模擬考試照實考規則：隨機抽題、只給英文題目、計時不暫停。交卷後看得到總分、各領域的弱點和每一步的對錯。正式版 21 題 2 小時，短版 6 題 40 分鐘，個人模式會保留最近 3 次正式版成績。

不想開虛擬機的時候，可以玩闖關挑戰：5 個領域各 2 關，加上混合魔王關，全部是選擇題，每題答完有講解和筆記出處。每天還有 3 個小任務，每週完成任一個就算有練。進度存在瀏覽器裡，可以匯出成檔案，換電腦再匯入。

一台主機可以多人共用，每人用自己的瀏覽器練習，練習機互不干擾，記憶體不夠時自動排隊。練習機只能連外網，碰不到主機和你的區域網路；閒置會自動關機，離開頁面就自動刪除。

安裝只要下載一個檔案來執行，全螢幕選單會帶你完成安裝、更新、設定與移除。

## 需要什麼

| 項目 | 最低 | 建議 |
|---|---|---|
| 作業系統 | Ubuntu Server 24.04 或 26.04（x86-64） | 同左 |
| 處理器 | 2 核，且有硬體虛擬化（虛擬機要開「巢狀虛擬化」） | 4 核以上 |
| 記憶體 | 4 GB | 8 GB 以上（多台主機、巢狀虛擬機的題目） |
| 硬碟可用空間 | 20 GB | 40 GB 以上 |
| 網路 | 能連到 cloud-images.ubuntu.com | — |

安裝程式的「環境評分」會逐項檢查並給分，不符合時告訴你怎麼處理。詳細規格與雲端主機設定見 [INSTALL.md](INSTALL.md)。

## 快速開始

在主機上（用一般帳號，需要能 sudo）。下面程式碼裡 `#` 開頭的行是說明，不用打：

```bash
# 1. 下載安裝程式與檢查碼（從 GitHub 的 Releases 頁面）
curl -fLO https://github.com/ikusupuroaj/opskata/releases/latest/download/opskata
curl -fLO https://github.com/ikusupuroaj/opskata/releases/latest/download/opskata.sha256
sha256sum -c opskata.sha256

# 2. 執行，進入全螢幕選單 → 選「安裝」
chmod +x opskata
sudo ./opskata
```

安裝約 3～5 分鐘。完成後畫面會顯示怎麼連線；之後隨時用 `sudo opskata` 回到選單。

> 為什麼不做成 `curl … | bash` 一行指令？程式本體就附在這個檔案裡，要整個檔案下載完才能解開。先下載再執行，你也能先核對檢查碼、看過內容。

不想用選單的話（例如一次部署多台）：

```bash
sudo ./opskata install --yes                                   # 全部用預設值：共用模式、連接埠 8790、只限本機
sudo ./opskata install --port 8080 --expose 192.168.1.0/24 --yes
./opskata --help
```

## 怎麼連進來

- **只限本機（預設，建議）**：網站只讓主機自己連，學員在自己電腦上開 ssh 通道，再用瀏覽器打開 `http://localhost:8790/`：

  ```bash
  ssh -N -L 8790:127.0.0.1:8790 <帳號>@<主機位址>
  ```

  `<帳號>@<主機位址>` 要換成你登入主機的帳號和主機的位址，兩邊的角括號不要留，例如 `ubuntu@192.168.1.50`（範例）。帳號忘了可以在主機上執行 `sudo opskata usage` 查，位址可以用 `hostname -I` 查。

- **對外開放**：在選單的「設定」改成對外開放，指定允許的來源網段（例如教室網段或 Tailscale 的 `100.64.0.0/10`），學員直接用瀏覽器開 `http://<主機位址>:<連接埠>/`。網站沒有 HTTPS 與帳號登入，請只在信任的網路使用。

## 管理選單

`sudo opskata` 會先顯示版本、授權、製作人與專案位置，主選單有：

| 選項 | 做什麼 |
|---|---|
| 安裝 | 環境評分 → 選安裝模式、連接埠、誰可以連進來 → 自動完成；偵測到舊版（lab-portal）會搬移設定與練習紀錄 |
| 更新 | 用新下載的檔案更新程式，設定與練習紀錄保留；失敗自動換回原版本 |
| 狀態 | 服務與網頁是否正常、開著哪些練習機、記憶體與硬碟、最近的錯誤 |
| 環境評分 | 檢查這台主機適不適合（滿分 100），每項附說明 |
| 設定 | 連接埠、對外開放（自動開關 ufw 的連接埠）、安裝模式（共用／個人） |
| 使用方式 | 連線方式、常用指令、檔案位置 |
| 移除 | 三種程度：只停用／再刪除所有練習機／全部清掉；本程式自動裝的軟體（Multipass、Node.js、nftables）會個別詢問 |

## 檔案位置

| 內容 | 位置 |
|---|---|
| 程式 | `/opt/opskata` |
| 設定 | `/etc/opskata/config.env`（說明見 [docs/CONFIG.md](docs/CONFIG.md)） |
| 練習紀錄 | `/var/lib/opskata` |
| 執行紀錄 | `/var/log/opskata`（`server.log`、`install.log`） |
| 背景服務 | `opskata.service`、`opskata-vm-guard.service` |
| 管理指令 | `/usr/local/sbin/opskata` |

## 文件

- [docs/GETTING_STARTED.md](docs/GETTING_STARTED.md)：新手指南，從一台電腦到做完第一題
- [INSTALL.md](INSTALL.md)：主機規格、雲端／虛擬化平台設定、安裝與常見問題
- [OPERATIONS.md](OPERATIONS.md)：日常維運、出狀況怎麼處理
- [docs/CONFIG.md](docs/CONFIG.md)：設定項目與自動規則（閒置關機、排隊、每人幾題、資安限制）
- [docs/AUTHORING.md](docs/AUTHORING.md)：新增或修改題目、程式結構
- [CHANGELOG.md](CHANGELOG.md)：更新紀錄

## 開發

零 npm 相依，Node.js 22 以上即可（從原始碼打包安裝檔也需要 Node.js，用來檢查題目格式）：

```bash
npm test                          # 單元測試＋題目格式檢查＋畫面測試（用電腦裡的 Chrome，沒有就跳過）
node server/server.js             # 本機啟動（需要 Multipass；資料寫在 state/）
scripts/build-installer.sh        # 產生單一檔案安裝程式 dist/opskata
node scripts/selftest-lab.js <題目 id> --rounds 3   # 在主機上用標準解答自動測試一題
```

## 授權

[MIT](LICENSE) © 2026 ikusupuroaj。可以自由使用、修改、散布（包含商業用途），但要保留原作者與授權聲明。

Linux Foundation Certified System Administrator®（LFCS）是 The Linux Foundation 的商標；本專案與 The Linux Foundation 無關，題目為依公開的能力清單自行設計的練習。

### 第三方元件

- xterm.js 6.0.0、@xterm/addon-fit 0.11.0（MIT）
- Inter 字型（OFL-1.1，Fontsource latin 子集）
- Phosphor Icons regular（MIT）
