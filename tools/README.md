# TimeTree 月份匯出（本機工具）

這個資料夾提供 **Node + Playwright** 工具：在你的電腦上開啟 TimeTree 公開分享頁，攔截 `public_events` JSON，並輸出 `events[]` JSON（也可一鍵寫入 SPA 的 `localStorage`）。

> 注意：TimeTree 公開分享頁是 SPA。工具主要透過 **Network 攔截** TimeTree 自己發出的 JSON（通常是 `.../public_events?from=...&to=...`），並用 UI 的 **Next month / Previous month**（`aria-label`）切到目標月份後再彙整資料。頁面/API 若改版可能需要再調整。

## 安裝

依賴安裝在 **`tools/`**：

```bash
cd tools
npm install
```

第一次使用 Playwright 可能需要安裝瀏覽器：

```bash
npx playwright install chromium
```

## 在專案根目錄執行（推薦）

專案根目錄也有 `package.json`，會把指令轉發到 `tools/`：

```bash
cd ..
npm run ptm:dev
npm run ptm:bridge
npm run ptm:proxy
```

## 與主 App「URL 一鍵導入」（推薦）

### 方式 A：單埠（最穩，避免 `Failed to fetch`）

在 `tools/`：

```bash
npm run ptm:dev
```

瀏覽器開 **`http://127.0.0.1:8080/`**（埠可改：`PTM_DEV_PORT=5173 npm run ptm:dev`）。

主 App 內 **Playwright 本機橋接** 請填 **與網址相同**，例如 `http://127.0.0.1:8080`（同源同埠）。

### 方式 B：靜態站 + 獨立橋接埠

```bash
npm run ptm:bridge
```

主 App 橋接填 `http://127.0.0.1:3848`（預設）。另開終端用 `py -m http.server` 等提供 SPA。

---

主 App 填 **TimeTree 公開分享頁 URL**（可含 `?monthly=2026-05-01`），按 **導入**。

若你選「**當月**」且網址裡有 **`monthly=`**，主 App 會**自動改抓該月**，不會再用電腦今天的月份（避免抓錯月或 0 筆）。

**若出現 `Failed to fetch`：**

1. 主頁請用 **http://**（https 頁面不能打 http 橋接）
2. 優先改用 **方式 A（`ptm:dev`）**
3. 確認終端機有 `listening`

若不想用橋接，將主 App 內該欄位**清空**即可改回純瀏覽器抓取（通常受 CORS 限制）。

## 匯出指定月份

```bash
npm run timetree:month -- --url "https://timetreeapp.com/public_calendars/tenrin_schedule?locale=en" --month 2026-05
```

成功後會產生：`tools/timetree_export_2026-05.json`

## 匯入到主 App（貼上 / JSON 檔）

1. 打開主 App
2. 左側選「貼上匯出」
3. 貼上 JSON 或選 `.json` 檔案
4. 按「導入」

## 一鍵：抓取 + 自動寫入 SPA（不需要貼上 JSON）

前提：你用本地靜態伺服器打開 SPA，讓瀏覽器 LocalStorage 的 origin 固定。

### 1) 先啟動 SPA（另開一個終端機）

在專案根目錄：

```bash
py -m http.server 5173
```

### 2) 一鍵匯入指定月份

在 `tools/`：

```bash
npm run ptm:import:month -- --url "https://timetreeapp.com/public_calendars/tenrin_schedule?locale=en" --month 2026-06 --origin http://localhost:5173
```

完成後刷新瀏覽器頁面，就會看到 events 已進入 SPA。

### 只有「把已匯出的 json 寫入 SPA」

```bash
npm run ptm:apply -- --file ./timetree_export_2026-06.json --month 2026-06 --calendarUrl "https://timetreeapp.com/public_calendars/tenrin_schedule?locale=en" --origin http://localhost:5173
```

## 瀏覽器 URL 匯入遇到 CORS（Failed to fetch）

瀏覽器不允許 `http://localhost:...` 上的網頁直接請求 `https://timetreeapp.com/api/...`，所以左側「URL」匯入常會失敗，這是正常現象。

你可以擇一：

### A) 本機 CORS 代理（給 URL 匯入測試用）

在 `tools/` 另開終端機：

```bash
npm run ptm:proxy
```

預設會聽 `http://127.0.0.1:3847`。在 SPA 的 **CORS Proxy** 欄位填：

```text
http://127.0.0.1:3847/proxy?url=
```

（末尾一定要有 `url=`；程式會自動接上編碼後的 TimeTree API 網址。）

埠號可改：`PTM_PROXY_PORT=4000 npm run ptm:proxy`

### B) 貼上匯出（不需代理）

把 `timetree_export_YYYY-MM.json` 整段貼到「貼上匯出」後導入。

### C) Playwright 橋接 / `ptm:dev`（推薦）

不必開代理，也不必在瀏覽器裡打 API。
