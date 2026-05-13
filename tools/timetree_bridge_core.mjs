/**
 * Playwright 橋接共用邏輯（供 ptm_playwright_bridge.mjs、ptm_dev_server.mjs 使用）。
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const EXPORT_SCRIPT = path.join(__dirname, "timetree_month_export.mjs");

export function corsHeaders(extra = {}) {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Accept",
    ...extra,
  };
}

function pad2(n) {
  return String(n).padStart(2, "0");
}

function parseYmd(ymd) {
  const m = String(ymd || "").trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const da = Number(m[3]);
  if (!y || !mo || !da) return null;
  return new Date(y, mo - 1, da, 0, 0, 0);
}

function enumerateMonthsBetween(fromYmd, toYmd) {
  const a = parseYmd(fromYmd);
  const b = parseYmd(toYmd);
  if (!a || !b) return [];
  const start = a <= b ? a : b;
  const end = a <= b ? b : a;
  const out = [];
  let y = start.getFullYear();
  let mo = start.getMonth();
  const endKey = end.getFullYear() * 12 + end.getMonth();
  while (y * 12 + mo <= endKey) {
    out.push(`${y}-${pad2(mo + 1)}`);
    mo++;
    if (mo > 11) {
      mo = 0;
      y++;
    }
  }
  return out;
}

function assertAllowedCalendarUrl(calendarUrl) {
  let u;
  try {
    u = new URL(calendarUrl);
  } catch {
    throw new Error("Invalid calendarUrl");
  }
  if (!/timetreeapp\.com$/i.test(u.hostname) && !/www\.timetreeapp\.com$/i.test(u.hostname)) {
    throw new Error("Forbidden: calendarUrl must be on timetreeapp.com");
  }
  if (!u.pathname.includes("/public_calendars/")) {
    throw new Error("Forbidden: calendarUrl must contain /public_calendars/");
  }
}

function startOfDayLocal(d) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0);
}

function addDaysLocal(d, days) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days, d.getHours(), d.getMinutes(), d.getSeconds());
}

function filterEventsByInclusiveLocalRange(events, fromYmd, toYmd) {
  const start = parseYmd(fromYmd);
  const end = parseYmd(toYmd);
  if (!start || !end) return events;
  const rangeStart = startOfDayLocal(start <= end ? start : end);
  const rangeEnd = startOfDayLocal(start <= end ? end : start);
  const endExclusive = addDaysLocal(rangeEnd, 1).getTime();
  const startMs = rangeStart.getTime();
  return events.filter((ev) => {
    const ms = Date.parse(String(ev?.start_time ?? ""));
    return !Number.isNaN(ms) && ms >= startMs && ms < endExclusive;
  });
}

function dedupeEvents(events) {
  const seen = new Set();
  const out = [];
  for (const e of events) {
    const k = `${e.title}::${String(e.start_time).slice(0, 16)}::${e.location || ""}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(e);
  }
  out.sort((a, b) => String(a.start_time).localeCompare(String(b.start_time)));
  return out;
}

function runMonthExport(calendarUrl, month) {
  const res = spawnSync(process.execPath, [EXPORT_SCRIPT, "--url", calendarUrl, "--month", month], {
    cwd: __dirname,
    encoding: "utf8",
    maxBuffer: 20 * 1024 * 1024,
    timeout: 180_000,
  });
  if (res.error) throw res.error;
  if (res.status !== 0) {
    const msg = [res.stderr, res.stdout].filter(Boolean).join("\n").trim() || `exit ${res.status}`;
    throw new Error(`timetree_month_export failed for ${month}: ${msg.slice(0, 800)}`);
  }
  const outFile = path.join(__dirname, `timetree_export_${month}.json`);
  if (!fs.existsSync(outFile)) {
    throw new Error(`Expected output missing: ${outFile}`);
  }
  const raw = fs.readFileSync(outFile, "utf8");
  const parsed = JSON.parse(raw);
  if (!Array.isArray(parsed)) throw new Error(`Invalid export JSON for ${month}`);
  return parsed;
}

/** @returns {Promise<string>} JSON string { ok, events, calendarName, meta } */
export async function handleTimetreeFetchPostBody(bodyStr) {
  let body;
  try {
    body = JSON.parse(bodyStr || "{}");
  } catch {
    throw new Error("Invalid JSON body");
  }
  const calendarUrl = String(body.calendarUrl ?? "").trim();
  const filterFromYmd = String(body.filterFromYmd ?? "").trim();
  const filterToYmd = String(body.filterToYmd ?? "").trim();
  if (!calendarUrl) throw new Error("Missing calendarUrl");
  if (!filterFromYmd || !filterToYmd) throw new Error("Missing filterFromYmd / filterToYmd");
  assertAllowedCalendarUrl(calendarUrl);

  const months = enumerateMonthsBetween(filterFromYmd, filterToYmd);
  if (!months.length) throw new Error("Invalid date range");

  const calendarName = await fetchCalendarNameBestEffort(calendarUrl);

  const merged = [];
  for (const month of months) {
    const chunk = runMonthExport(calendarUrl, month);
    merged.push(...chunk);
  }

  const filtered = filterEventsByInclusiveLocalRange(merged, filterFromYmd, filterToYmd);
  const events = dedupeEvents(filtered);

  return JSON.stringify({
    ok: true,
    events,
    calendarName,
    meta: { months, eventCount: events.length },
  });
}

async function fetchCalendarNameBestEffort(calendarUrl) {
  const fallback = inferCalendarNameFromUrl(calendarUrl);
  try {
    const res = await fetch(calendarUrl, {
      method: "GET",
      redirect: "follow",
      headers: {
        "User-Agent": "PTM-bridge/1.0",
        Accept: "text/html",
      },
    });
    if (!res.ok) return fallback;
    const html = await res.text();
    const og = html.match(/<meta[^>]+property=[\"']og:title[\"'][^>]+content=[\"']([^\"']+)[\"'][^>]*>/i)?.[1];
    const title = html.match(/<title[^>]*>([^<]+)<\/title>/i)?.[1];
    const raw = (og || title || "").trim();
    if (!raw) return fallback;
    return raw.replace(/\s*-\s*TimeTree\s*$/i, "").trim() || fallback;
  } catch {
    return fallback;
  }
}

function inferCalendarNameFromUrl(calendarUrl) {
  try {
    const u = new URL(calendarUrl);
    const parts = u.pathname.split("/").filter(Boolean);
    const idx = parts.indexOf("public_calendars");
    const slug = idx >= 0 ? parts[idx + 1] : "";
    return slug ? slug.replaceAll("_", " ") : "";
  } catch {
    return "";
  }
}
