function pad2(n) {
  return String(n).padStart(2, "0");
}

export function parseYmd(ymd) {
  const m = String(ymd || "").trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (!y || !mo || !d) return null;
  return new Date(y, mo - 1, d, 0, 0, 0);
}

export function startOfDayLocal(d) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0);
}

export function addDaysLocal(d, days) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days, d.getHours(), d.getMinutes(), d.getSeconds());
}

export function startOfWeekMondayLocal(d) {
  const day = d.getDay(); // Sun=0
  const delta = (day + 6) % 7; // Mon->0
  return startOfDayLocal(addDaysLocal(d, -delta));
}

export function monthRangeFromYmd(anchorYmd) {
  const anchor = parseYmd(anchorYmd);
  if (!anchor) return null;
  const start = startOfDayLocal(new Date(anchor.getFullYear(), anchor.getMonth(), 1, 0, 0, 0));
  const end = startOfDayLocal(new Date(anchor.getFullYear(), anchor.getMonth() + 1, 0, 0, 0, 0));
  return { start, end };
}

export function currentLocalMonthRangeFromDate(anchorDate = new Date()) {
  const d = anchorDate instanceof Date && !Number.isNaN(anchorDate.getTime()) ? anchorDate : new Date();
  const ymd = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  return monthRangeFromYmd(ymd);
}

/**
 * TimeTree 分享連結常帶 ?monthly=YYYY-MM-DD；若使用者仍選「當月」會以「今天」為曆，
 * 與網址月份不一致時 Playwright/篩選會抓錯或得到 0 筆。
 */
export function inferMonthRangeFromTimetreeCalendarUrl(calendarUrl) {
  try {
    const u = new URL(calendarUrl);
    const raw = u.searchParams.get("monthly")?.trim();
    if (!raw) return null;
    if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
      return monthRangeFromYmd(raw);
    }
    if (/^\d{4}-\d{2}$/.test(raw)) {
      return monthRangeFromYmd(`${raw}-01`);
    }
  } catch {
    return null;
  }
  return null;
}

export function rangeFromYmd(fromYmd, toYmd) {
  const a = parseYmd(fromYmd);
  const b = parseYmd(toYmd);
  if (!a || !b) return null;
  const start = startOfDayLocal(a <= b ? a : b);
  const end = startOfDayLocal(a <= b ? b : a);
  return { start, end };
}

export function extractPublicCalendarSlug(calendarUrl) {
  try {
    const u = new URL(calendarUrl);
    const parts = u.pathname.split("/").filter(Boolean);
    const idx = parts.indexOf("public_calendars");
    if (idx >= 0 && parts[idx + 1]) return parts[idx + 1];
    return "";
  } catch {
    return "";
  }
}

export function getLocalUtcOffsetSeconds() {
  const minutes = -new Date().getTimezoneOffset();
  return minutes * 60;
}

export function isoLocalFromMs(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(
    d.getSeconds()
  )}`;
}

export function* iterPublicEventWindows({ rangeStart, rangeEndInclusive }) {
  const endExclusive = addDaysLocal(startOfDayLocal(rangeEndInclusive), 1);
  let w0 = startOfWeekMondayLocal(startOfDayLocal(rangeStart));
  // Safety cap: avoid infinite loops if something is wrong.
  for (let i = 0; i < 24; i++) {
    const w1 = addDaysLocal(w0, 35);
    yield { fromMs: w0.getTime(), toMs: w1.getTime() };
    if (w1.getTime() >= endExclusive.getTime()) return;
    w0 = w1;
  }
}

export function extractPublicEventsArray(payload) {
  if (!payload || typeof payload !== "object") return [];
  if (Array.isArray(payload.public_events)) return payload.public_events;
  // Some responses might nest differently; keep a tiny fallback.
  if (Array.isArray(payload.events)) return payload.events;
  return [];
}

export function mapTimeTreePublicEventToRaw(ev) {
  if (!ev || typeof ev !== "object") return null;
  const title = String(ev.title ?? ev.summary ?? ev.name ?? "").trim();
  const startRaw = ev.start_time ?? ev.starts_at ?? ev.start_at ?? ev.startAt ?? ev.start?.time ?? ev.start;
  if (!title || startRaw === undefined || startRaw === null) return null;
  const endRaw = ev.end_time ?? ev.ends_at ?? ev.end_at ?? ev.endAt ?? ev.end?.time ?? ev.end ?? startRaw;
  return {
    id: String(ev.id ?? ev.event_id ?? ""),
    title,
    start_time: typeof startRaw === "number" ? isoLocalFromMs(startRaw) : String(startRaw),
    end_time: typeof endRaw === "number" ? isoLocalFromMs(endRaw) : String(endRaw),
    tags: Array.isArray(ev.tags) ? ev.tags.map(String) : [],
    location: String(ev.location ?? ev.place ?? ev.venue ?? "").trim(),
  };
}
