# opskata 維運修煉場：維運手冊

> 適用版本：0.13.x｜最後更新：2026-12-08
> 給誰看：負責顧主機的人（講師、助教、自己架的學員）。安裝請看 [INSTALL.md](INSTALL.md)，設定項目見 [docs/CONFIG.md](docs/CONFIG.md)，出題請看 [docs/AUTHORING.md](docs/AUTHORING.md)。

---

## 1. 先分清楚：這台主機是哪一種

| 主機 | 怎麼裝的 | 啟動／停止／看狀態 |
|---|---|---|
| **安裝版**（用 `opskata` 安裝程式） | 背景服務 `opskata`，開機自動啟動、當掉 10 秒內自動重啟 | `sudo opskata status`；`sudo systemctl start｜stop｜restart opskata` |
| **開發用**（直接從原始碼資料夾執行） | 沒有裝成服務，由開發者自己啟動、關閉；當掉不會自己起來 | 在原始碼資料夾執行 `scripts/ctl.sh start｜stop｜restart｜status` |

兩種不要混用：裝成服務的主機執行 `ctl.sh start` 時會提醒你改用 systemctl。

本手冊裡的 `multipass` 指令，都要用執行網站的帳號跑（安裝時的那個一般帳號，`sudo opskata status` 會顯示）。Multipass 只信任第一個連上它的帳號，用別的帳號或 `sudo multipass` 會顯示 `not authenticated`。
**不要用 `pkill -f node` 之類的指令停後端**，可能連自己的 ssh 一起殺掉。

---

## 2. 重要檔案在哪

| 檔案（安裝版） | 內容 | 可以刪嗎 |
|---|---|---|
| `/etc/opskata/config.env` | 設定（連接埠、對外開放、保留記憶體等，見 docs/CONFIG.md） | 不要刪；改完 `sudo systemctl restart opskata`。連接埠與對外開放請用 `sudo opskata config` 改，才會一起調整防火牆 |
| `/etc/opskata/installed.env` | 安裝紀錄（版本、執行帳號、本程式自動裝了哪些軟體、開了哪些防火牆規則），移除時依它清理 | 不要刪、不要手改 |
| `/var/lib/opskata/sessions.json` | 目前有哪些練習機、何時建立、最近一次成績 | 不要在後端執行中刪除或手改；要清空請先停後端 |
| `/var/lib/opskata/exams.json` | 進行中或剛考完的模擬考試（每人一場；後端重啟後接著考） | 不要在後端執行中刪除或手改 |
| `/var/lib/opskata/exams-history.json` | 每人最近 3 場正式版模擬考試的成績與出題紀錄（下一場出題會參考） | 要刪單筆請用模擬考試首頁成績旁的「刪除」；不要在後端執行中手改 |
| `/var/lib/opskata/sessions.json.corrupt-<時間>` | 狀態檔損壞時保存下來的壞檔（見第 5 節「狀態檔損壞」） | 處理完可以刪 |
| `/var/log/opskata/server.log` | 後端紀錄（錯誤、自動關機、自動刪除都寫在這裡） | 可以，見第 6 節 |
| `/var/log/opskata/server.log.1`、`.2.gz`… | 自動分割出來的舊紀錄（留 5 份） | 可以 |
| `/var/log/opskata/install.log` | 安裝、更新、移除的過程紀錄 | 可以 |
| `/opt/opskata/` | 程式本體（更新時整個換掉，不要在這裡改東西） | 用 `sudo opskata uninstall` 移除 |

開發用的主機：狀態與紀錄在原始碼資料夾的 `state/`，設定用環境變數寫在指令前面，例如 `LAB_IDLE_MIN=60 scripts/ctl.sh restart`。

---

## 3. 例行檢查

**每次開課前（5 分鐘）**

1. 執行 `sudo opskata status`：服務「執行中」、網頁有回應、練習機網路限制「生效中」、最近沒有新的錯誤。
2. 沒有遺留的練習機：`multipass list`。opskata 開的都是 `lpvm-` 開頭；沒人在練習時應該一台都沒有。
3. 硬碟與記憶體夠：`df -h /` 剩 10 GB 以上；`free -m` 的 available 欄位，扣掉保留量後還夠開一題（單台題目約 2 GB）。
4. 對外開放的主機：從一台學員電腦打開網頁，確認連得到。

**每週**

- 跑一次自動測試（見第 7 節）。

---

## 4. 更新到新版

1. 確認沒有人正在練習（`multipass list` 沒有 `lpvm-` 機器），或先通知學員。
2. 下載新版的 `opskata` 與 `opskata.sha256`，核對檢查碼（`sha256sum -c opskata.sha256`）。
3. 執行 `sudo ./opskata update`。會先顯示這一版的更新內容，確認後：換上新程式（舊的先留著）→ 重啟服務 → 確認網頁有回應。**失敗會自動換回原版本**。設定與練習紀錄不動。
4. 開首頁確認打得開。

**後端重啟對學員的影響**：練習機不會被關，成績也存在紀錄裡。學員重新整理頁面就能接著做；**重啟後 10 分鐘內**回來都不會被當成「離開頁面」而刪機（`LAB_RESTART_GRACE_SEC`，預設 600 秒）。

**從舊版（lab-portal）升級**：舊版沒有 `update`，直接執行 `sudo ./opskata` 選「安裝」，會偵測到舊版並搬移（見 INSTALL.md 第 5 節）。

---

## 5. 出狀況怎麼處理

| 學員看到／你看到 | 原因 | 處理 |
|---|---|---|
| 網頁打不開 | 後端沒在執行，或學員的 ssh 通道斷了 | 先請學員重開 ssh 通道；還是不行就 `sudo opskata status`，沒在跑就 `sudo systemctl start opskata`。一直起不來：`sudo journalctl -u opskata -n 50` 與 `sudo tail -50 /var/log/opskata/server.log` |
| 「這台電腦的網段不在允許清單內」 | 對外開放時，學員電腦的位址不在允許的網段 | `sudo opskata config` →「對外開放」加上那個網段 |
| 對外開放，學員連線逾時 | 防火牆擋住 | `sudo ufw status` 看有沒有註記 `opskata` 的規則；雲端主機還要開安全群組 |
| 「主機記憶體不足」 | 開這一題會吃掉主機保留給自己的記憶體 | 刪掉其他練習；`free -m` 看是不是有別的程式吃記憶體；長期不夠就加大主機記憶體 |
| 「主機硬碟空間不足」 | Multipass 所在的硬碟快滿了 | 先 `multipass list` 看有哪些機器，確認沒人在用後 `multipass delete --purge <名稱>`；`df -h /` 確認；清掉主機上不需要的檔案 |
| 「批改失敗：練習機沒有回應」 | 練習機忙或卡住，驗收腳本沒有跑完 | 請學員等幾秒再按一次「驗證」；一直失敗就按「重新建立」。紀錄裡會有 `批改失敗 code=…` 與錯誤原文 |
| 「建立練習機失敗」 | 下載映像失敗、Multipass 出錯 | 看 server.log 的「建立失敗」那一行；`multipass list` 看有沒有卡住的機器；網路正常後請學員重新建立 |
| 一直顯示「處理中」 | 正常不會發生（出錯時一定會解除）。若發生，多半是 Multipass 本身卡住 | `multipass list` 有沒有回應；沒回應就 `sudo snap restart multipass`，再 `sudo systemctl restart opskata` |
| 紀錄出現「狀態檔損壞」 | `sessions.json` 被寫壞（例如硬碟滿了） | 後端已把壞檔改名保存，**這次執行期間不會自動刪任何沒有紀錄的練習機**（避免誤刪）。處理：`multipass list` 列出 `lpvm-` 機器 → 確認沒人在用後手動 `multipass delete --purge <名稱>` → 重啟後端 → 刪掉 `sessions.json.corrupt-*` |
| `multipass list` 沒回應，`journalctl -u snap.multipass.multipassd` 有「dnsmasq died … port 53」 | Multipass 背景服務崩潰（上游問題 canonical/multipass#5476），上次開的 dnsmasq 留下來佔住 53 埠 | 安裝時已裝好自動恢復（`/opt/opskata/scripts/mp-guard.sh`）：systemd 永不放棄重啟，每次啟動前先結束殘留的 Multipass dnsmasq 與 qemu（只動 `/snap/multipass/` 底下的，不動 libvirt、LXD 的）。qemu 鎖著映像檔會讓新的背景服務一啟動就結束，所以必須結束；原本開著的練習機會被重新開機，硬碟資料保留，opskata 恢復後會自動重新接上。`sudo opskata status` 看「Multipass 自動恢復」是否生效；沒生效就 `sudo /opt/opskata/scripts/mp-guard.sh install`，再 `sudo systemctl restart snap.multipass.multipassd` |
| 主機上有 `lpvm-` 機器但網頁上看不到 | 沒有紀錄的機器（孤兒） | 後端每 30 秒盤點一次，會自動刪除；狀態檔損壞期間除外（見上一列） |

**記憶體不足時誰先被結束**：網站後端設成最後才結束（`OOMScoreAdjust=-500`）；練習機（`lpvm-` 開頭）的 qemu 由計時器 `opskata-mp-guard.timer` 每 30 秒設成優先結束（`oom_score_adj` 500），其他 Multipass 機器不動。查看：`systemctl list-timers opskata-mp-guard.timer`、`sudo journalctl -u opskata-mp-guard -n 20`。

**練習機的自動規則**（閒置 30 分鐘關機、連續開機 2 小時關機、關機 8 小時刪除、離開頁面 2 分鐘刪除、每 30 秒盤點一次）：完整表與調整方式見 [docs/CONFIG.md](docs/CONFIG.md)。

---

## 6. 紀錄檔與備份

- **紀錄檔自動分割**：安裝時設定好系統內建的 logrotate（`/etc/logrotate.d/opskata`），每天檢查一次，`/var/log/opskata/*.log` 超過 20 MB 就分割，留最近 5 份（舊的壓縮成 `.gz`），後端不用重啟。開發用的主機要自己執行一次 `scripts/log-rotate.sh install <紀錄資料夾>`；每次 `ctl.sh start` 另外會把上一份改名成 `server.log.prev`。
- **要備份的只有** `/etc/opskata/config.env`（設定）。練習機與 `/var/lib/opskata` 都是暫時的，不用備份。
- 不做自動備份：狀態檔是暫時資料，壞了後端會自己處理（見第 5 節）。監控目前靠第 3 節的例行檢查。

---

## 7. 品質檢查工具

| 指令 | 在哪裡跑 | 做什麼 |
|---|---|---|
| `npm test` | 開發機 | 自動測試（含故障演練中可以自動化的部分、題目格式檢查、闖關頁操作與練習頁破版），全部要通過才能發布。畫面測試需要 Chrome 或 Chromium（路徑特殊時用 `CHROME_PATH` 指定），沒有時會顯示跳過（skipped）：發布前 skipped 要是 0 |
| `node scripts/check-labs.js` | 任何地方 | 題目格式檢查 |
| `node scripts/selftest-lab.js <題目 id> --rounds 3` | 練習主機（安裝版在 `/opt/opskata` 執行） | 開測試機（`lptest-` 開頭）→ 作答前應全錯 → 跑標準解答 → 應全對，結束自動刪除 |
| `sudo opskata score` | 任何 Ubuntu 主機 | 安裝前環境評分（只讀） |
| `/opt/opskata/scripts/vm-guard-check.sh` | 練習主機 | 開一台測試機（`lptest-guard`）往外連，確認練習機連不到主機與區域網路、連得到外網；結束自動刪除 |
| `scripts/build-installer.sh` | 開發機 | 產生單一檔案安裝程式 `dist/opskata` 與檢查碼 |

---

## 8. 故障演練清單

商業計畫的品質標準要求「每一種會讓後端停掉或誤刪練習機的情況，都要有對應的演練」。分兩類：**自動**的每次 `npm test` 都會跑；**手動**的在真機上照步驟做，每次大改後端後做一次。

| # | 情況 | 期望結果 | 驗法 | 最近結果 |
|---|---|---|---|---|
| F1 | 怪網址（`/%`、`/%E0%A4%A`、資料夾路徑、編碼過的 `../`、不合法的 HTTP） | 回 400／404，服務不停，讀不到網頁資料夾外的檔案 | 自動（app.test.js）＋手動 curl | 通過（2026-12-03） |
| F2 | 開機、刪除、建立失敗 | 解除「處理中」、頁面看到可理解的錯誤、紀錄保留可再試 | 自動 | 通過 |
| F3 | 漏網的非同步錯誤 | 只寫紀錄，服務不停 | 自動（測試檢查沒有漏網錯誤）＋ server.js 最後防線 | 通過 |
| F4 | 狀態檔寫到一半、內容不對、無法改名 | 不刪任何練習機、壞檔保存、壞檔存不了就拒絕啟動 | 自動＋手動（真機上寫壞狀態檔） | 通過（2026-12-03） |
| F5 | 讀不到 Multipass | 盤點不刪任何東西 | 自動 | 通過 |
| F6 | 批改時練習機沒回應 | 顯示「批改失敗」，不是 0 分 | 自動 | 通過 |
| F7 | 終端機連線途中斷線、程序啟動失敗 | 斷線後 shell 保留約 2 分鐘，同一個分頁回來就接回；逾時、交卷、服務關閉時一定關掉；練習機重開機或關機時，保留中的馬上關，頁面還開著的隨頁面斷線關、不能再接回。不留下沒人收的程序，服務不停 | 自動 | 通過 |
| F8 | 後端被強制結束（`kill -9`） | 安裝版：10 秒內自動重啟。所有主機：重啟後練習機還在、成績還在、10 分鐘內回來可以接著做 | 手動 | 通過（2026-12-03，手動管理的主機；安裝版的自動重啟於安裝實測時 6 秒內恢復） |
| F9 | 同時建立兩題、記憶體或硬碟不夠 | 拒絕並說明原因；建立中的題目先預留，兩題不會一起通過檢查 | 自動＋手動（調高保留量） | 通過（2026-12-03） |
| F10 | 盤點重疊執行、多個請求同時查狀態 | 不重疊、只問 Multipass 一次 | 自動 | 通過 |
| F11 | 主機重開機 | 安裝版：服務自動啟動；開著的練習機由 Multipass 在關機時暫停存檔、開機後接著跑，練習進度保留；網頁終端機會自動重連約 1 分 45 秒（0.14.1 起；之前約 30 秒），超過再按「重新連線」；用 ssh 通道連線時，通道會跟著斷，要在這段時間內重新開好通道才會自動接回 | 手動（2026-12-03 安裝實測；2026-12-12 正式主機 0.14.0 開著暖身題重開，約 1 分鐘恢復，驗證、網路限制都正常） | 通過 |

**手動演練步驟**（在練習主機上，經 ssh；`curl` 打 `http://127.0.0.1:8790`）：

- F1：`curl -s -o /dev/null -w '%{http_code}\n' 'http://127.0.0.1:8790/%'`（期望 400）、`.../assets/css`（期望 404），之後首頁仍回 200。
- F8：建一題 → 按一次驗證 → `kill -9 <後端 PID>` → 啟動後端（安裝版由 systemd 自動做）→ `curl …/api/labs/<題目>/env` 狀態仍是 ready、成績還在 → 等超過 2 分鐘（離開頁面的時限）練習機仍在。
- F4：停後端 → 把狀態檔（安裝版 `/var/lib/opskata/sessions.json`，開發用 `state/sessions.json`）改成 `{broken` → 啟動 → 紀錄出現「狀態檔損壞」、有 `corrupt-` 檔、等 30 秒以上練習機仍在 → 照第 5 節處理。
- F9：用 `LAB_DISK_RESERVE_MB=99999999` 啟動後端（手動管理的主機：`LAB_DISK_RESERVE_MB=99999999 scripts/ctl.sh restart`；安裝版：寫進 `/etc/opskata/config.env` 再 `sudo systemctl restart opskata`，演練完記得改回）→ 建立 → 看到「主機硬碟空間不足」→ 用正常設定重啟。

演練紀錄寫在本節下方，最新的放最上面。

**2026-12-03（Ubuntu Desktop，手動管理的主機，版本 0.3.x）**
- F1：`/%`、`/%E0%A4%A` → 400；`/assets/css`、編碼過的 `../`、不存在的題目 → 404；首頁仍 200。
- F8：隨機出題建一題（45 秒就緒）→ 驗證 0/5 → `kill -9` 後端 → 重新啟動 → 狀態 ready、成績 0/5、抽到的值都還在 → 等 160 秒（超過離開頁面的 120 秒）練習機仍在，紀錄沒有刪除動作。
- F4：寫壞狀態檔後啟動 → 紀錄「狀態檔損壞，已改名保存」、每輪盤點只警告「不自動刪除」→ 40 秒後練習機仍在 → 照第 5 節手動刪機、重啟、刪壞檔。
- F9：`LAB_DISK_RESERVE_MB=99999999` → 建立回「主機硬碟空間不足…」（507），沒有開出任何機器 → 正常設定重啟。
- 結束時：`multipass list` 沒有任何機器，首頁 200。

---

## 9. 授權（預留）

目前是**開源版**（MIT 授權）：後端啟動時會經過一個授權檢查（`server/license.js`），開源版一律通過，啟動訊息會顯示 `open-source`。
將來若要「匯入授權檔才能啟動」，只改 `server/license.js`：授權檔放 `config/license.json`（不進版本庫），用公開金鑰驗簽章，沒通過就不啟動。
程式開源時任何人都能拿掉這段檢查，所以授權真正能保護的是不開源的題目包，不是後端程式本身。
