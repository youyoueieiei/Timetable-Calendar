# Personalized Timetable Manager

純前端 SPA（LocalStorage 自動保存）+ 本機 `tools/` 腳本（Playwright 抓取 TimeTree 公開行事曆）。

## 快速開始（推薦：單埠）

1) 安裝依賴（只需一次；依賴裝在 `tools/`）：

```bash
cd tools
npm install
npx playwright install chromium
cd ..
```

2) 啟動「靜態頁 + Playwright 橋接」同一個埠（避免跨埠 `Failed to fetch`）：

```bash
npm run ptm:dev
```

3) 瀏覽器開：

- `http://127.0.0.1:8080/`（埠可改：`PTM_DEV_PORT=5173 npm run ptm:dev`）

4) 在頁面左側：

- **Playwright 本機橋接**：填 **與網址相同**，例如 `http://127.0.0.1:8080`
- **TimeTree URL**：貼公開行事曆連結（可含 `?monthly=YYYY-MM-DD`）
- **Source 名稱**：可留空；留空時 URL 匯入會優先用 URL 的 `public_calendars/<slug>` 當來源名（例如 `ilife_official`）

> 重要：請用 **http://** 開頁面。若用 **https://** 開頁面，瀏覽器通常會擋住對 **http://** 橋接的請求。

## 專案根目錄 npm 指令（轉發到 `tools/`）

你也可以在專案根目錄執行：

```powershell
npm run ptm:dev
npm run ptm:bridge
npm run ptm:proxy
npm run timetree:month -- --url "..." --month YYYY-MM
npm run ptm:apply -- ...
npm run ptm:import:month -- ...
```

（根目錄 `package.json` 只是轉發到 `tools/package.json`。）

## 資料儲存

- **狀態**：`localStorage` key `ptm_state_v1`（sources / events / selections）
- **設定**：`localStorage` key `ptm_settings_v1`（例如 CORS Proxy、Playwright 橋接位址）

## 匯入行為摘要

### URL 匯入（推薦搭配 `npm run ptm:bridge` 或 `npm run ptm:dev`）

- 會透過本機橋接呼叫與 `timetree_month_export.mjs` 相同的 Playwright 流程抓取 `public_events`。
- 若網址含 `?monthly=...` 且你選「**當月**」，會自動對齊該月份範圍（避免用「今天所在月」抓錯）。

### 貼上匯入

- 支援貼上 JSON 陣列、或選 `.json` 檔案。
- Source 名稱可留空：預設使用 `貼上匯入`。

### 同名來源合併

- 不論名稱是手動填寫或自動產生，只要「正規化後」相同就會合併到同一個 Source（忽略大小寫、空白、並把 `_` 視為空白）。

### 刪除來源

- 在「來源篩選」卡片右上角有 **×**：先勾選要刪的來源，再點 **×**（避免誤觸）。

### 月曆

- 點日期可篩選左側事件列表。
- 不同來源以不同顏色 dot 標記（每天最多 5 個來源 dot）。

## 更完整的工具文件

請看：`tools/README.md`（月份匯出、apply、import、proxy 等細節）。
