import { DataService, PTM_STATE_STORAGE_KEY } from "./data/DataService.js";
import { applyFilters, deriveAllTags } from "./domain/filtering.js";
import {
  currentLocalMonthRangeFromDate,
  inferMonthRangeFromTimetreeCalendarUrl,
  rangeFromYmd,
} from "./domain/timetreePublicEvents.js";
import { render } from "./ui/render.js";

const root = document;

const SETTINGS_KEY = "ptm_settings_v1";

function startOfLocalMonth(d) {
  return new Date(d.getFullYear(), d.getMonth(), 1, 0, 0, 0);
}

function shiftCalendarMonth(delta) {
  const cur = ui.calendarMonth instanceof Date ? ui.calendarMonth : startOfLocalMonth(new Date());
  ui.calendarMonth = new Date(cur.getFullYear(), cur.getMonth() + delta, 1, 0, 0, 0);
}

const ui = {
  importMode: "url", // 'url' | 'paste'
  importScope: "month", // 'month' | 'range'
  selectedSourceIds: new Set(),
  selectedTags: new Set(),
  showSelectedOnly: false,
  corsProxyPrefix: "",
  playwrightBridgeBase: "http://127.0.0.1:3848",
  selectedDayYmd: "",
  /** 已展開「修改時間」面板的 event id */
  timeEditorOpenIds: new Set(),
  /** 已展開「備注」面板的 event id */
  noteEditorOpenIds: new Set(),
  lastMessageTimeout: null,
  calendarMonth: startOfLocalMonth(new Date()),
};

let state = DataService.loadState();

try {
  boot();
} catch (err) {
  console.error(err);
  const msg = root.getElementById("importMessage");
  if (msg) {
    msg.classList.remove("isHidden", "isOk");
    msg.classList.add("isError");
    msg.textContent = `頁面初始化失敗：${String(err?.message ?? err)}。請用本機伺服器開啟（例如 VS Code Live Server），勿直接用 file:// 開檔。`;
  }
}

function boot() {
  bindStaticUi();
  bindCrossTabStorageSync();
  hydrateDefaults();
  // Some environments may skip the first rAF paint on refresh; render immediately and then again on next frame.
  try {
    doRender({ fade: false });
  } catch {
    // ignore; the scheduled render below will retry
  }
  scheduleRender({ fade: false });
  window.setTimeout(() => scheduleRender({ fade: false }), 32);
}

/** Avoid stale in-memory `state` overwriting newer data (e.g. another tab imported first). */
function bindCrossTabStorageSync() {
  window.addEventListener("storage", (e) => {
    if (e.key !== PTM_STATE_STORAGE_KEY && e.key !== `${PTM_STATE_STORAGE_KEY}__bak` && e.key !== null) return;
    state = DataService.loadState();
    scheduleRender({ fade: false });
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    state = DataService.loadState();
    scheduleRender({ fade: false });
  });
  window.addEventListener("pageshow", (ev) => {
    if (ev.persisted) {
      state = DataService.loadState();
      scheduleRender({ fade: false });
    }
  });
}

function bindStaticUi() {
  root.getElementById("importForm").addEventListener("submit", onImportSubmit);

  root.getElementById("importModeUrl").addEventListener("click", () => setImportMode("url"));
  root.getElementById("importModePaste").addEventListener("click", () => setImportMode("paste"));

  root.getElementById("importScopeMonth").addEventListener("change", () => setImportScope("month"));
  root.getElementById("importScopeRange").addEventListener("change", () => setImportScope("range"));

  root.getElementById("calPrevBtn").addEventListener("click", () => {
    shiftCalendarMonth(-1);
    scheduleRender({ fade: false });
  });
  root.getElementById("calNextBtn").addEventListener("click", () => {
    shiftCalendarMonth(1);
    scheduleRender({ fade: false });
  });

  root.getElementById("focusModeToggle").addEventListener("change", (e) => {
    ui.showSelectedOnly = !!e.target.checked;
    scheduleRender({ fade: true });
  });

  root.getElementById("clearAllBtn").addEventListener("click", () => {
    const ok = confirm("確定要清除所有 Sources / Events / Selections 嗎？此操作無法復原。");
    if (!ok) return;
    DataService.clearAll();
    state = DataService.loadState();
    ui.selectedSourceIds.clear();
    ui.selectedTags.clear();
    ui.timeEditorOpenIds.clear();
    ui.noteEditorOpenIds.clear();
    ui.showSelectedOnly = false;
    showMessage({ kind: "ok", text: "已清除全部資料。" });
    scheduleRender({ fade: false });
  });

  // Manual add event modal
  root.getElementById("addEventBtn")?.addEventListener("click", () => {
    openManualEventModal();
  });
  root.getElementById("manualEventCloseBtn")?.addEventListener("click", () => closeManualEventModal());
  root.getElementById("manualEventCancelBtn")?.addEventListener("click", () => closeManualEventModal());
  root.getElementById("manualEventModal")?.addEventListener("click", (e) => {
    // click on overlay closes
    if (e.target === root.getElementById("manualEventModal")) closeManualEventModal();
  });
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeManualEventModal();
  });
  root.getElementById("manualEventForm")?.addEventListener("submit", (e) => {
    e.preventDefault();
    onManualEventSubmit();
  });

  root.getElementById("selectVisibleBtn").addEventListener("click", () => {
    state = DataService.loadState();
    const visible = getVisibleEvents();
    const nextSelections = { ...state.user_selections };
    for (const ev of visible) nextSelections[ev.id] = true;
    setPersistedState({ ...state, user_selections: nextSelections });
    scheduleRender({ fade: true });
  });

  root.getElementById("unselectVisibleBtn").addEventListener("click", () => {
    state = DataService.loadState();
    const visible = getVisibleEvents();
    const nextSelections = { ...state.user_selections };
    for (const ev of visible) nextSelections[ev.id] = false;
    setPersistedState({ ...state, user_selections: nextSelections });
    scheduleRender({ fade: true });
  });

  root.getElementById("deleteSelectedSourcesBtn")?.addEventListener("click", () => {
    state = DataService.loadState();
    const ids = [...ui.selectedSourceIds];
    if (!ids.length) {
      showMessage({ kind: "error", text: "請先勾選要刪除的來源（來源篩選）。" });
      return;
    }
    const names = ids
      .map((id) => (state.sources ?? []).find((s) => s?.id === id)?.name || id)
      .join("、");
    const ok = confirm(`確定要刪除以下來源及其所有 events 嗎？\n\n${names}\n\n此操作無法復原。`);
    if (!ok) return;

    let next = DataService.loadState();
    for (const id of ids) next = DataService.removeSource({ state: next, sourceId: id });
    setPersistedState(next);
    ui.selectedSourceIds.clear();
    showMessage({ kind: "ok", text: `已刪除 ${ids.length} 個來源。` });
    scheduleRender({ fade: true });
  });

  // Event delegation for pills + selection toggles.
  root.addEventListener("change", (e) => {
    const t = e.target;
    if (!(t instanceof HTMLElement)) return;
    const action = t.dataset.action;
    if (action === "toggle-pill") {
      const group = t.dataset.group;
      const id = t.dataset.id;
      if (!group || !id) return;
      togglePill({ group, id, checked: t.checked });
      scheduleRender({ fade: true });
    }

    if (action === "toggle-selection") {
      const eventId = t.dataset.eventId;
      if (!eventId) return;
      const latest = DataService.loadState();
      const next = { ...latest.user_selections, [eventId]: !!t.checked };
      setPersistedState({ ...latest, user_selections: next });
      scheduleRender({ fade: false });
    }
  });

  // Click delegation: apply event time edits + calendar day picking.
  root.addEventListener("click", (e) => {
    const t = e.target;
    if (!(t instanceof HTMLElement)) return;

    const toggleNoteBtn = t.closest?.('[data-action="toggle-note-editor"]');
    if (toggleNoteBtn instanceof HTMLElement) {
      const eventId = String(toggleNoteBtn.dataset.eventId ?? "").trim();
      if (!eventId) return;
      if (ui.noteEditorOpenIds.has(eventId)) ui.noteEditorOpenIds.delete(eventId);
      else ui.noteEditorOpenIds.add(eventId);
      scheduleRender({ fade: false });
      return;
    }

    const saveNoteBtn = t.closest?.('[data-action="save-event-note"]');
    if (saveNoteBtn instanceof HTMLElement) {
      const card = saveNoteBtn.closest(".eventCard");
      const eventId = String(saveNoteBtn.dataset.eventId ?? "").trim();
      const noteEl = card?.querySelector?.('[data-field="event-note"]');
      if (!(noteEl instanceof HTMLTextAreaElement) || !eventId) return;
      const latest = DataService.loadState();
      const result = DataService.updateEventNote({ state: latest, eventId, note: noteEl.value });
      if (!result.ok) {
        showMessage({ kind: "error", text: result.error });
        return;
      }
      setPersistedState(result.state);
      ui.noteEditorOpenIds.delete(eventId);
      showMessage({ kind: "ok", text: "已保存備注。" });
      scheduleRender({ fade: true });
      return;
    }

    const toggleTimeBtn = t.closest?.('[data-action="toggle-time-editor"]');
    if (toggleTimeBtn instanceof HTMLElement) {
      const eventId = String(toggleTimeBtn.dataset.eventId ?? "").trim();
      if (!eventId) return;
      if (ui.timeEditorOpenIds.has(eventId)) ui.timeEditorOpenIds.delete(eventId);
      else ui.timeEditorOpenIds.add(eventId);
      scheduleRender({ fade: false });
      return;
    }

    const applyBtn = t.closest?.('[data-action="apply-event-time"]');
    if (applyBtn instanceof HTMLElement) {
      const card = applyBtn.closest(".eventCard");
      const eventId = String(applyBtn.dataset.eventId ?? "").trim();
      const startIn = card?.querySelector?.('[data-field="event-start"]');
      const endIn = card?.querySelector?.('[data-field="event-end"]');
      if (!(startIn instanceof HTMLInputElement) || !(endIn instanceof HTMLInputElement) || !eventId) return;
      const latest = DataService.loadState();
      const result = DataService.updateEventTimes({
        state: latest,
        eventId,
        rawStart: startIn.value,
        rawEnd: endIn.value,
      });
      if (!result.ok) {
        showMessage({ kind: "error", text: result.error });
        return;
      }
      setPersistedState(result.state);
      ui.timeEditorOpenIds.delete(eventId);
      showMessage({ kind: "ok", text: "已更新時間。" });
      scheduleRender({ fade: true });
      return;
    }

    const el = t.closest?.('[data-action="pick-day"]');
    if (!(el instanceof HTMLElement)) return;
    const ymd = String(el.dataset.ymd ?? "");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return;
    ui.selectedDayYmd = ui.selectedDayYmd === ymd ? "" : ymd;
    if (ui.selectedDayYmd) {
      const d = new Date(`${ui.selectedDayYmd}T00:00:00`);
      if (!Number.isNaN(d.getTime())) ui.calendarMonth = startOfLocalMonth(d);
    }
    scheduleRender({ fade: true });
  });

  root.getElementById("corsProxyInput").addEventListener("input", (e) => {
    ui.corsProxyPrefix = String(e.target.value ?? "");
    saveSettings();
  });

  const bridgeEl = root.getElementById("playwrightBridgeInput");
  if (bridgeEl) {
    bridgeEl.addEventListener("input", (e) => {
      ui.playwrightBridgeBase = String(e.target.value ?? "").trim();
      saveSettings();
    });
  }
}

function openManualEventModal() {
  const modal = root.getElementById("manualEventModal");
  if (!(modal instanceof HTMLElement)) return;
  modal.classList.remove("isHidden");
  modal.setAttribute("aria-hidden", "false");

  const titleEl = root.getElementById("manualEventTitleInput");
  const dateEl = root.getElementById("manualEventDateInput");
  const timeEl = root.getElementById("manualEventTimeInput");
  const colorEl = root.getElementById("manualEventColorInput");
  const today = new Date().toISOString().slice(0, 10);

  if (titleEl instanceof HTMLInputElement) titleEl.value = "";
  if (dateEl instanceof HTMLInputElement) dateEl.value = today;
  if (timeEl instanceof HTMLInputElement) timeEl.value = "";
  if (colorEl instanceof HTMLInputElement && !colorEl.value) colorEl.value = "#2563eb";

  window.setTimeout(() => {
    if (titleEl instanceof HTMLInputElement) titleEl.focus();
  }, 0);
}

function closeManualEventModal() {
  const modal = root.getElementById("manualEventModal");
  if (!(modal instanceof HTMLElement)) return;
  modal.classList.add("isHidden");
  modal.setAttribute("aria-hidden", "true");
}

function onManualEventSubmit() {
  const titleEl = root.getElementById("manualEventTitleInput");
  const dateEl = root.getElementById("manualEventDateInput");
  const timeEl = root.getElementById("manualEventTimeInput");
  const colorEl = root.getElementById("manualEventColorInput");
  const title = titleEl instanceof HTMLInputElement ? titleEl.value : "";
  const dateYmd = dateEl instanceof HTMLInputElement ? dateEl.value : "";
  const timeHm = timeEl instanceof HTMLInputElement ? timeEl.value : "";
  const color = colorEl instanceof HTMLInputElement ? colorEl.value : "";

  const latest = DataService.loadState();
  const result = DataService.addManualEvent({ state: latest, title, dateYmd, timeHm, markerColor: color });
  if (!result.ok) {
    showMessage({ kind: "error", text: result.error });
    return;
  }

  setPersistedState(result.state);
  ui.selectedSourceIds.add("src_manual");
  ui.selectedDayYmd = ""; // keep calendar dots visible
  const d = new Date(`${dateYmd}T00:00:00`);
  if (!Number.isNaN(d.getTime())) ui.calendarMonth = startOfLocalMonth(d);

  closeManualEventModal();
  showMessage({ kind: "ok", text: "已新增活動。" });
  scheduleRender({ fade: true });
}

function hydrateDefaults() {
  loadSettingsIntoUi();
  const today = new Date().toISOString().slice(0, 10);
  root.getElementById("importRangeFrom").value = today;
  root.getElementById("importRangeTo").value = today;
  setImportMode("url");
  setImportScope("month");
}

function setImportMode(mode) {
  ui.importMode = mode;

  const btnUrl = root.getElementById("importModeUrl");
  const btnPaste = root.getElementById("importModePaste");
  const urlField = root.getElementById("urlField");
  const pasteField = root.getElementById("pasteField");

  const isUrl = mode === "url";
  btnUrl.classList.toggle("isActive", isUrl);
  btnPaste.classList.toggle("isActive", !isUrl);
  btnUrl.setAttribute("aria-selected", String(isUrl));
  btnPaste.setAttribute("aria-selected", String(!isUrl));

  urlField.classList.toggle("isHidden", !isUrl);
  pasteField.classList.toggle("isHidden", isUrl);
}

function setImportScope(scope) {
  ui.importScope = scope === "range" ? "range" : "month";

  const radioMonth = root.getElementById("importScopeMonth");
  const radioRange = root.getElementById("importScopeRange");
  const rangeFields = root.getElementById("importRangeFields");

  radioMonth.checked = ui.importScope === "month";
  radioRange.checked = ui.importScope === "range";
  rangeFields.classList.toggle("isHidden", ui.importScope !== "range");
}

function readImportRangeOrThrow() {
  if (ui.importScope === "month") {
    const r = currentLocalMonthRangeFromDate(new Date());
    if (!r) throw new Error("無法計算當月日期範圍。");
    return r;
  }

  const fromYmd = root.getElementById("importRangeFrom").value;
  const toYmd = root.getElementById("importRangeTo").value;
  if (!fromYmd || !toYmd) throw new Error("請選擇日期範圍（起迄）。");
  const r = rangeFromYmd(fromYmd, toYmd);
  if (!r) throw new Error("日期範圍格式不正確（需 YYYY-MM-DD）。");
  return r;
}

/** URL 模式且選「當月」時，若網址帶 monthly=，優先對齊該月（避免與電腦今天月份不一致）。 */
function resolveImportRangeForUrlSubmit(calendarUrl) {
  if (ui.importScope === "month" && calendarUrl) {
    const inferred = inferMonthRangeFromTimetreeCalendarUrl(calendarUrl);
    if (inferred) return { range: inferred, alignedFromUrl: true };
  }
  return { range: readImportRangeOrThrow(), alignedFromUrl: false };
}

function normalizeTimeTreeUrlInput(raw) {
  const s = String(raw ?? "").trim();
  if (!s) return "";
  try {
    return new URL(s).toString();
  } catch {
    // 常見：貼上缺少協定；先前若用 type=url 會被瀏覽器擋下導致「點了沒反應」
    try {
      const noLeadingSlashes = s.replace(/^\/+/, "");
      return new URL(`https://${noLeadingSlashes}`).toString();
    } catch {
      return s;
    }
  }
}

function assertValidImportInputsOrShowError() {
  const name = root.getElementById("sourceNameInput").value.trim();

  if (ui.importMode === "url") {
    const raw = root.getElementById("timetreeUrlInput").value.trim();
    if (!raw) {
      showMessage({ kind: "error", text: "請輸入 TimeTree 公開分享頁 URL。" });
      return null;
    }
    let url;
    try {
      url = normalizeTimeTreeUrlInput(raw);
      new URL(url);
    } catch {
      showMessage({ kind: "error", text: "URL 格式不正確。請使用完整網址（建議以 https:// 開頭）。" });
      return null;
    }
    if (!/\/public_calendars\//i.test(url)) {
      showMessage({
        kind: "error",
        text: "URL 需包含 /public_calendars/<slug>（TimeTree 公開行事曆連結）。",
      });
      return null;
    }
    return { name, url };
  }

  return { name };
}

async function readPasteOrJsonFileText() {
  const fileEl = root.getElementById("timetreeJsonFile");
  const file = fileEl && "files" in fileEl ? fileEl.files?.[0] : undefined;
  if (file) {
    return await file.text();
  }
  return root.getElementById("timetreePasteInput").value;
}

async function onImportSubmit(e) {
  e.preventDefault();

  const inputs = assertValidImportInputsOrShowError();
  if (!inputs) return;

  const { name } = inputs;
  showMessage({ kind: "ok", text: "導入中…" });

  try {
    let range;
    let alignedFromUrl = false;
    if (ui.importMode === "url") {
      const resolved = resolveImportRangeForUrlSubmit(inputs.url);
      range = resolved.range;
      alignedFromUrl = resolved.alignedFromUrl;
    } else {
      range = readImportRangeOrThrow();
    }

    let imported;
    if (ui.importMode === "url") {
      const ac = new AbortController();
      const t = window.setTimeout(() => ac.abort(), 240_000);
      try {
        imported = await DataService.importFromTimeTreeUrl({
          name,
          url: inputs.url,
          range,
          proxyPrefix: ui.corsProxyPrefix,
          playwrightBridgeBase: ui.playwrightBridgeBase,
          fetchSignal: ac.signal,
        });
      } finally {
        window.clearTimeout(t);
      }
    } else {
      let text;
      try {
        text = await readPasteOrJsonFileText();
      } catch (err) {
        showMessage({ kind: "error", text: `讀取檔案失敗：${String(err?.message ?? err)}` });
        return;
      }
      if (!String(text ?? "").trim()) {
        showMessage({ kind: "error", text: "請貼上內容，或選擇 .json 檔案。" });
        return;
      }
      imported = DataService.importFromTimeTreePaste({ name, text, dateRange: range });
      const fileEl = root.getElementById("timetreeJsonFile");
      if (fileEl) fileEl.value = "";
    }

    const latest = DataService.loadState();
    const merged = DataService.mergeImported({ state: latest, ...imported });
    setPersistedState(merged);

    // auto narrow source filter to newly added source (but keep user's tags untouched)
    ui.selectedSourceIds.add(imported.source.id);

    // Snap calendar to the imported window's month (start month).
    ui.calendarMonth = startOfLocalMonth(range.start);

    const alignHint = alignedFromUrl ? "（已依網址 ?monthly= 對齊該月範圍）" : "";
    showMessage({ kind: "ok", text: `已導入：${imported.events.length} 個 events。${alignHint}` });
    scheduleRender({ fade: true });
  } catch (err) {
    showMessage({ kind: "error", text: String(err?.message ?? err) });
  }
}

function togglePill({ group, id, checked }) {
  const set = group === "sourceFilter" ? ui.selectedSourceIds : ui.selectedTags;
  if (checked) set.add(id);
  else set.delete(id);
}

function setPersistedState(next) {
  state = next;
  const ok = DataService.saveState(state);
  if (!ok) {
    showMessage({
      kind: "error",
      text: "無法寫入瀏覽器儲存（localStorage 可能已滿或被阻擋）。資料可能無法在重新整理後保留；請釋放空間、避免無痕模式、或固定使用同一個網址（例如不要混用 localhost 與 127.0.0.1）。",
    });
  }
}

function getVisibleEvents() {
  return applyFilters({
    events: state.events,
    userSelections: state.user_selections,
    selectedSourceIds: ui.selectedSourceIds,
    selectedTags: ui.selectedTags,
    showSelectedOnly: ui.showSelectedOnly,
  });
}

let renderHandle = null;
function scheduleRender({ fade }) {
  if (renderHandle) cancelAnimationFrame(renderHandle);
  renderHandle = requestAnimationFrame(() => doRender({ fade }));
}

function doRender({ fade }) {
  const grid = root.getElementById("eventsGrid");
  if (grid && fade) {
    grid.classList.add("isFading");
    window.setTimeout(() => grid.classList.remove("isFading"), 140);
  }

  const allTags = deriveAllTags(state.events);
  const visibleEventsBeforeDay = getVisibleEvents();
  let visibleEvents = visibleEventsBeforeDay;
  if (ui.selectedDayYmd) {
    visibleEvents = visibleEvents.filter((ev) => String(ev?.start_time ?? "").slice(0, 10) === ui.selectedDayYmd);
  }
  const selectedCount = Object.values(state.user_selections ?? {}).filter(Boolean).length;

  const summaryTextParts = [
    `Sources：${state.sources.length}`,
    `Events：${state.events.length}`,
    `已選：${selectedCount}`,
    `顯示中：${visibleEvents.length}`,
  ];
  if (ui.selectedDayYmd) summaryTextParts.push(`日期：${ui.selectedDayYmd}`);
  const summaryText = summaryTextParts.join(" · ");

  const delBtn = root.getElementById("deleteSelectedSourcesBtn");
  if (delBtn instanceof HTMLButtonElement) {
    delBtn.disabled = ui.selectedSourceIds.size === 0;
  }

  render({
    root,
    viewModel: {
      sources: state.sources,
      allTags,
      selectedSourceIds: ui.selectedSourceIds,
      selectedTags: ui.selectedTags,
      visibleEvents,
      /** 月曆圓點：仍依來源／標籤等篩選，但不套用「點選日期」篩選，避免選到無事件日時圓點全消失 */
      calendarEvents: visibleEventsBeforeDay,
      userSelections: state.user_selections,
      showSelectedOnly: ui.showSelectedOnly,
      summaryText,
      calendarMonth: ui.calendarMonth,
      selectedDayYmd: ui.selectedDayYmd,
      timeEditorOpenIds: ui.timeEditorOpenIds,
      noteEditorOpenIds: ui.noteEditorOpenIds,
    },
  });
}

function showMessage({ kind, text }) {
  const el = root.getElementById("importMessage");
  if (!el) return;
  el.classList.remove("isHidden", "isError", "isOk");
  el.classList.toggle("isError", kind === "error");
  el.classList.toggle("isOk", kind === "ok");
  el.textContent = text;
  el.scrollIntoView({ block: "nearest", behavior: "smooth" });

  if (ui.lastMessageTimeout) window.clearTimeout(ui.lastMessageTimeout);
  const shouldKeep =
    kind === "error" &&
    (text.includes("Playwright 本機橋接失敗") || text.includes("無法連到 Playwright 本機橋接") || text.includes("Failed to fetch"));
  const timeoutMs = shouldKeep ? 60_000 : kind === "error" ? 20_000 : kind === "ok" && text.includes("導入中") ? 240_000 : 3200;
  ui.lastMessageTimeout = window.setTimeout(() => {
    el.classList.add("isHidden");
  }, timeoutMs);
}

function loadSettingsIntoUi() {
  const el = root.getElementById("corsProxyInput");
  const bridgeEl = root.getElementById("playwrightBridgeInput");
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    const prefix = typeof parsed?.corsProxyPrefix === "string" ? parsed.corsProxyPrefix : "";
    ui.corsProxyPrefix = prefix;
    el.value = prefix;

    const hasBridgeKey =
      parsed && typeof parsed === "object" && Object.prototype.hasOwnProperty.call(parsed, "playwrightBridgeBase");
    const bridge = hasBridgeKey ? String(parsed.playwrightBridgeBase ?? "").trim() : "http://127.0.0.1:3848";
    ui.playwrightBridgeBase = bridge;
    if (bridgeEl) bridgeEl.value = bridge;
  } catch {
    ui.corsProxyPrefix = "";
    el.value = "";
    ui.playwrightBridgeBase = "http://127.0.0.1:3848";
    if (bridgeEl) bridgeEl.value = ui.playwrightBridgeBase;
  }
}

function saveSettings() {
  try {
    localStorage.setItem(
      SETTINGS_KEY,
      JSON.stringify({
        corsProxyPrefix: ui.corsProxyPrefix,
        playwrightBridgeBase: ui.playwrightBridgeBase,
      })
    );
  } catch {
    // ignore
  }
}

