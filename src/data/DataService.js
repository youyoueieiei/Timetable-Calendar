import { TimeTreeAdapter } from "../integrations/timetree/TimeTreeAdapter.js";
import { fetchEventsViaPlaywrightBridge } from "../integrations/timetree/playwrightBridgeClient.js";
import { normalizeImportedEvents } from "../domain/validate.js";
import { formatLocalIso, toIsoLocalDateTime } from "../domain/util.js";

export const PTM_STATE_STORAGE_KEY = "ptm_state_v1";
const STORAGE_BAK_KEY = `${PTM_STATE_STORAGE_KEY}__bak`;
const MANUAL_SOURCE_ID = "src_manual";

export const StorageApi = {
  load() {
    const tryParse = (raw) => {
      if (!raw) return null;
      const v = JSON.parse(raw);
      return v && typeof v === "object" ? v : null;
    };
    try {
      const raw = localStorage.getItem(PTM_STATE_STORAGE_KEY);
      if (raw) {
        const v = tryParse(raw);
        if (v) return v;
      }
    } catch {
      // fall through to backup
    }
    try {
      const bak = localStorage.getItem(STORAGE_BAK_KEY);
      if (bak) {
        const v = tryParse(bak);
        if (v) return v;
      }
    } catch {
      return null;
    }
    return null;
  },
  save(state) {
    const payload = JSON.stringify({
      sources: state.sources ?? [],
      events: state.events ?? [],
      user_selections: state.user_selections ?? {},
    });
    localStorage.setItem(PTM_STATE_STORAGE_KEY, payload);
    try {
      localStorage.setItem(STORAGE_BAK_KEY, payload);
    } catch {
      // backup is best-effort (quota)
    }
  },
  clear() {
    localStorage.removeItem(PTM_STATE_STORAGE_KEY);
    localStorage.removeItem(STORAGE_BAK_KEY);
  },
};

function emptyState() {
  return { sources: [], events: [], user_selections: {} };
}

function uid(prefix) {
  return `${prefix}_${Math.random().toString(16).slice(2)}_${Date.now().toString(16)}`;
}

function pad2(n) {
  return String(n).padStart(2, "0");
}

function localYmd(d) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export const DataService = {
  loadState() {
    const loaded = StorageApi.load();
    if (!loaded || typeof loaded !== "object") return emptyState();

    const sources = Array.isArray(loaded.sources) ? loaded.sources : [];
    const events = Array.isArray(loaded.events) ? loaded.events : [];
    const user_selections = loaded.user_selections && typeof loaded.user_selections === "object" ? loaded.user_selections : {};

    return { sources, events, user_selections };
  },

  saveState(state) {
    try {
      StorageApi.save(state);
      return true;
    } catch (e) {
      console.warn("[ptm] localStorage save failed", e);
      return false;
    }
  },

  clearAll() {
    StorageApi.clear();
  },

  /**
   * 手動新增活動（預設 08:00–09:00）。
   * markerColor: CSS color string (e.g. #2563eb)
   */
  addManualEvent({ state, title, dateYmd, timeHm, markerColor }) {
    const t = String(title ?? "").trim();
    const ymd = String(dateYmd ?? "").trim();
    const hm = String(timeHm ?? "").trim();
    const color = String(markerColor ?? "").trim();
    if (!t) return { ok: false, error: "請輸入活動標題。" };
    if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return { ok: false, error: "日期格式不正確（需 YYYY-MM-DD）。" };

    const timePart = /^\d{2}:\d{2}$/.test(hm) ? hm : "08:00";
    const start_time = toIsoLocalDateTime(`${ymd}T${timePart}:00`);
    // Default duration 60 minutes.
    const startMs = Date.parse(start_time);
    const end_time = Number.isNaN(startMs) ? "" : formatLocalIso(new Date(startMs + 60 * 60 * 1000));
    if (!start_time || !end_time) return { ok: false, error: "無法解析日期。" };

    const next = {
      sources: [...(state.sources ?? [])],
      events: [...(state.events ?? [])],
      user_selections: { ...(state.user_selections ?? {}) },
    };

    if (!next.sources.find((s) => s?.id === MANUAL_SOURCE_ID)) {
      next.sources.push({ id: MANUAL_SOURCE_ID, name: "手動新增", url: "" });
    }

    const id = uid("evt");
    next.events.push({
      id,
      source_id: MANUAL_SOURCE_ID,
      title: t,
      start_time,
      end_time,
      tags: [],
      location: "",
      marker_color: color || "",
    });
    // Manual events default to "参加/已選".
    next.user_selections[id] = true;

    return { ok: true, state: next, eventId: id };
  },

  /**
   * 更新事件備注（可為空字串以清除）。
   * @returns {{ ok: true, state: object } | { ok: false, error: string }}
   */
  updateEventNote({ state, eventId, note }) {
    const id = String(eventId ?? "").trim();
    if (!id) return { ok: false, error: "缺少事件 id。" };
    const text = String(note ?? "").trimEnd();

    const events = [...(state.events ?? [])];
    const idx = events.findIndex((e) => e?.id === id);
    if (idx < 0) return { ok: false, error: "找不到該事件（可能已被刪除）。" };

    const prev = events[idx];
    events[idx] = { ...prev, note: text };

    return {
      ok: true,
      state: {
        sources: [...(state.sources ?? [])],
        events,
        user_selections: { ...(state.user_selections ?? {}) },
      },
    };
  },

  async importFromTimeTreeUrl({ name, url, range, proxyPrefix, playwrightBridgeBase, fetchSignal }) {
    const sourceId = uid("src");
    const filterFromYmd = localYmd(range.start);
    const filterToYmd = localYmd(range.end);

    const bridge = String(playwrightBridgeBase ?? "").trim();
    let rawEvents;
    let bridgeCalendarName = "";
    let bridgeError = "";
    let usedBridge = false;

    if (bridge) {
      try {
        const bridgeResult = await fetchEventsViaPlaywrightBridge({
          baseUrl: bridge,
          calendarUrl: url,
          filterFromYmd,
          filterToYmd,
          signal: fetchSignal,
        });
        rawEvents = bridgeResult.events;
        bridgeCalendarName = bridgeResult.calendarName;
        usedBridge = true;
      } catch (e) {
        bridgeError = String(e?.message ?? e);
      }
    }

    if (!usedBridge) {
      try {
        rawEvents = await TimeTreeAdapter.fromSharePageUrlBestEffort({ url, proxyPrefix, range });
      } catch (e) {
        const browserErr = String(e?.message ?? e);
        if (bridgeError) {
          throw new Error(
            [
              "Playwright 本機橋接失敗：",
              bridgeError,
              "",
              "已改試瀏覽器直接抓取，仍失敗：",
              browserErr,
              "",
              "請確認已在 tools/ 執行 npm run ptm:bridge（或 ptm:dev），且「Playwright 橋接」正確（預設 http://127.0.0.1:3848）；或設定 CORS Proxy / 改用貼上匯出。",
            ].join("\n")
          );
        }
        throw e;
      }
    }

    const resolvedName = resolveSourceName({ providedName: name, calendarUrl: url, bridgeCalendarName });
    const source = { id: sourceId, name: resolvedName, url };
    const events = normalizeImportedEvents({ sourceId: source.id, rawEvents });
    return { source, events };
  },

  importFromTimeTreePaste({ name, text, dateRange }) {
    const resolvedName = String(name ?? "").trim() || "貼上匯入";
    const source = { id: uid("src"), name: resolvedName, url: "" };
    const rawEvents = TimeTreeAdapter.fromPastedText({ text, dateRange });
    const events = normalizeImportedEvents({ sourceId: source.id, rawEvents });
    return { source, events };
  },

  mergeImported({ state, source, events }) {
    const next = {
      sources: [...(state.sources ?? [])],
      events: [...(state.events ?? [])],
      user_selections: { ...(state.user_selections ?? {}) },
    };

    // Merge by source name (case-insensitive): if same name exists, reuse its id and merge events into one "case".
    const normalized = normalizeSourceName(source?.name);
    const existing =
      normalized &&
      next.sources.find((s) => normalizeSourceName(s?.name) === normalized);

    let targetSourceId = source.id;
    if (existing) {
      targetSourceId = existing.id;
      // mutate incoming object so caller (UI) uses the merged source id
      source.id = existing.id;
      // update existing url if it was empty and new one is present
      const existingUrl = String(existing.url ?? "").trim();
      const incomingUrl = String(source.url ?? "").trim();
      if (!existingUrl && incomingUrl) existing.url = incomingUrl;
      // keep existing name casing as-is; do not push a new source row
    } else {
      next.sources.push(source);
    }

    const existingIndexByKey = new Map();
    next.events.forEach((e, idx) => {
      existingIndexByKey.set(`${e.source_id}::${e.id}`, idx);
    });

    for (const ev of events) {
      const normalizedEv = { ...ev, source_id: targetSourceId };
      const key = `${normalizedEv.source_id}::${normalizedEv.id}`;
      const idx = existingIndexByKey.get(key);
      if (idx === undefined) {
        next.events.push(normalizedEv);
        existingIndexByKey.set(key, next.events.length - 1);
      } else {
        next.events[idx] = normalizedEv;
      }

      if (next.user_selections[normalizedEv.id] === undefined) {
        next.user_selections[normalizedEv.id] = false;
      }
    }

    return next;
  },

  /**
   * 手動更新單一 event 的開始／結束時間（維持 id 不變）。
   * @returns {{ ok: true, state: object } | { ok: false, error: string }}
   */
  updateEventTimes({ state, eventId, rawStart, rawEnd }) {
    const id = String(eventId ?? "").trim();
    const rs = String(rawStart ?? "").trim();
    const re = String(rawEnd ?? "").trim();
    if (!id) return { ok: false, error: "缺少事件 id。" };
    if (!rs || !re) return { ok: false, error: "請填寫開始與結束的日期時間。" };

    const start_time = toIsoLocalDateTime(rs.length === 16 ? `${rs}:00` : rs);
    const end_time = toIsoLocalDateTime(re.length === 16 ? `${re}:00` : re);
    if (!start_time || !end_time) return { ok: false, error: "無法解析日期時間。" };

    const sMs = Date.parse(start_time);
    const eMs = Date.parse(end_time);
    if (Number.isNaN(sMs) || Number.isNaN(eMs)) return { ok: false, error: "日期時間無效。" };
    if (eMs < sMs) return { ok: false, error: "結束時間不可早於開始時間。" };

    const events = [...(state.events ?? [])];
    const idx = events.findIndex((e) => e?.id === id);
    if (idx < 0) return { ok: false, error: "找不到該事件（可能已被刪除）。" };

    const prev = events[idx];
    events[idx] = { ...prev, start_time, end_time };

    return {
      ok: true,
      state: {
        sources: [...(state.sources ?? [])],
        events,
        user_selections: { ...(state.user_selections ?? {}) },
      },
    };
  },

  removeSource({ state, sourceId }) {
    const sid = String(sourceId ?? "").trim();
    if (!sid) return state;

    const nextSources = (state.sources ?? []).filter((s) => s?.id !== sid);
    const removedEventIds = new Set();
    const nextEvents = [];
    for (const e of state.events ?? []) {
      if (!e) continue;
      if (e.source_id === sid) {
        removedEventIds.add(e.id);
        continue;
      }
      nextEvents.push(e);
    }

    const nextSelections = { ...(state.user_selections ?? {}) };
    for (const id of removedEventIds) delete nextSelections[id];

    return {
      sources: nextSources,
      events: nextEvents,
      user_selections: nextSelections,
    };
  },
};

function normalizeSourceName(name) {
  // Normalize so that:
  // - case differences don't matter
  // - leading/trailing whitespace doesn't matter
  // - multiple spaces collapse
  // - underscores are treated like spaces (e.g. ilife_official vs "ilife official")
  return String(name ?? "")
    .trim()
    .toLowerCase()
    .replaceAll("_", " ")
    .replace(/\s+/g, " ");
}

function resolveSourceName({ providedName, calendarUrl, bridgeCalendarName }) {
  const p = String(providedName ?? "").trim();
  if (p) return p;
  // Prefer slug token from URL (e.g. ilife_official) for stable naming.
  try {
    const u = new URL(calendarUrl);
    const parts = u.pathname.split("/").filter(Boolean);
    const idx = parts.indexOf("public_calendars");
    const slug = idx >= 0 ? parts[idx + 1] : "";
    if (slug) return slug;
  } catch {
    // ignore
  }
  // Fallback: use TimeTree display name from bridge.
  const b = String(bridgeCalendarName ?? "").trim();
  if (b) return b;
  return "TimeTree";
}

