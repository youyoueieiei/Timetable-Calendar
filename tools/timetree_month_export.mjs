import { chromium } from "playwright";
import fs from "node:fs/promises";
import path from "node:path";

const DEFAULT_URL = "https://timetreeapp.com/public_calendars/tenrin_schedule?locale=en";
const TIMETREE_ORIGIN = "https://timetreeapp.com";

function usage() {
  return [
    "Usage:",
    "  npm run timetree:month -- --url <TimeTreePublicCalendarUrl> --month YYYY-MM",
    "  (optional) add --debug 1 to write html/screenshot + network log",
    "",
    "Examples:",
    `  npm run timetree:month -- --url "${DEFAULT_URL}" --month 2026-05`,
    `  npm run timetree:month -- --url "${DEFAULT_URL}" --month 2026-05 --debug 1`,
    "",
    "Output:",
    "  Writes ./timetree_export_YYYY-MM.json (events[]) to this tools/ folder.",
  ].join("\n");
}

function getArg(name) {
  const idx = process.argv.indexOf(name);
  if (idx < 0) return "";
  return String(process.argv[idx + 1] ?? "");
}

function must(v, msg) {
  if (!v) throw new Error(msg);
  return v;
}

function isValidMonth(m) {
  return /^\d{4}-\d{2}$/.test(m);
}

function toMonthStartEnd(month) {
  const [y, mm] = month.split("-").map((x) => Number(x));
  const start = new Date(y, mm - 1, 1, 0, 0, 0);
  const end = new Date(y, mm, 0, 23, 59, 59);
  return { start, end };
}

function startOfDayLocal(d) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0);
}

function addDaysLocal(d, days) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days, d.getHours(), d.getMinutes(), d.getSeconds());
}

function startOfWeekMondayLocal(d) {
  // JS: Sun=0 ... Sat=6. We want Monday as 0.
  const day = d.getDay();
  const delta = (day + 6) % 7; // Mon->0, Tue->1, ... Sun->6
  return startOfDayLocal(addDaysLocal(d, -delta));
}

function isoLocal(d) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(
    d.getSeconds()
  )}`;
}

function stableEventId({ title, start_time, end_time, location }) {
  const s = [title, start_time, end_time, location].join("::");
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = (h + ((h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24))) >>> 0;
  }
  return `evt_${h.toString(16).padStart(8, "0")}`;
}

function asErrorMessage(err) {
  if (err instanceof Error && err.message) return err.message;
  return String(err ?? "Unknown error");
}

function tryParseDateMs(v) {
  if (!v) return NaN;
  if (typeof v === "number") return v;
  if (typeof v === "string") {
    // ISO-ish
    const d = new Date(v);
    if (!Number.isNaN(d.getTime())) return d.getTime();
    // epoch as string
    const n = Number(v);
    if (!Number.isNaN(n) && n > 0) return n;
  }
  return NaN;
}

function extractEventLikeObjects(rootObj) {
  // Find objects with title + start/end (or start_time/end_time).
  const out = [];
  const visited = new Set();

  const walk = (node) => {
    if (!node) return;
    if (typeof node !== "object") return;
    if (visited.has(node)) return;
    visited.add(node);

    if (Array.isArray(node)) {
      for (const x of node) walk(x);
      return;
    }

    const title = node.title ?? node.summary ?? node.name;
    const start = node.start_time ?? node.start?.time ?? node.startAt ?? node.start_at ?? node.start;
    const end = node.end_time ?? node.end?.time ?? node.endAt ?? node.end_at ?? node.end;

    if (title && start) {
      out.push({
        id: String(node.id ?? node.event_id ?? ""),
        title: String(title).trim(),
        start_time: start,
        end_time: end ?? start,
        tags: Array.isArray(node.tags) ? node.tags.map(String) : [],
        location: node.location ? String(node.location) : "",
      });
    }

    for (const k of Object.keys(node)) {
      walk(node[k]);
    }
  };

  walk(rootObj);
  return out;
}

function withinMonth(ms, start, end) {
  return ms >= start.getTime() && ms <= end.getTime();
}

async function main() {
  const url = getArg("--url") || DEFAULT_URL;
  const month = must(getArg("--month"), usage());
  const debug = getArg("--debug") === "1";
  if (!isValidMonth(month)) throw new Error(`Invalid --month. Expected YYYY-MM, got: ${month}`);

  const { start, end } = toMonthStartEnd(month);

  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({
    userAgent:
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36",
  });

  const publicEventsJson = [];
  const networkLog = [];

  page.on("response", async (res) => {
    try {
      const ct = (res.headers()["content-type"] || "").toLowerCase();
      const url = res.url();
      const looksJson = ct.includes("application/json") || url.includes(".json") || url.includes("/api/") || url.includes("graphql");
      if (!looksJson) return;
      const status = res.status();
      networkLog.push({ url, status, ct });
      if (status < 200 || status >= 300) return;
      const body = await res.text();
      if (!body || body.length < 2) return;
      const parsed = JSON.parse(body);
      // Primary source: TimeTree public calendar events endpoint (what DevTools Network shows).
      if (url.includes("timetreeapp.com") && url.includes("/public_events")) {
        publicEventsJson.push({ url, parsed });
      }
    } catch {
      // ignore
    }
  });

  // Navigate first to establish browser context (cookies/headers). Some API calls fail outside browser.
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 60_000 });
  await page.waitForTimeout(1200);

  // Move the calendar UI to target month to trigger the app to load that month's events.
  // (Many public calendars only load a small window at first render.)
  const targetLabel = monthLabelEn(month);
  await ensureMonthVisibleByClickingNav(page, { targetLabel, debug });
  await page.waitForTimeout(1200);

  // Encourage more loads (some pages load only on scroll).
  for (let i = 0; i < 6; i++) {
    await page.mouse.wheel(0, 1600);
    await page.waitForTimeout(500);
  }

  // Try to capture any embedded state in page HTML as fallback.
  const html = await page.content();
  const embeddedCandidates = [];
  const nextDataRegex = /<script[^>]*id=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i;
  const nextMatch = html.match(nextDataRegex);
  if (nextMatch?.[1]) embeddedCandidates.push(nextMatch[1]);
  const scriptJsonRegex = /<script[^>]*type=["']application\/json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = scriptJsonRegex.exec(html))) embeddedCandidates.push(m[1]);

  const extractedRaw = [];
  for (const { parsed } of publicEventsJson) {
    extractedRaw.push(...extractEventsFromTimeTreePublicEventsPayload(parsed));
  }
  for (const raw of embeddedCandidates) {
    try {
      extractedRaw.push(...extractEventLikeObjects(JSON.parse(raw.trim())));
    } catch {
      // ignore
    }
  }

  const events = normalizeAndFilterMonth({ extractedRaw, start, end });

  if (debug) {
    const debugDir = process.cwd();
    await fs.writeFile(path.join(debugDir, `timetree_debug_${month}.html`), html, "utf8");
    await page.screenshot({ path: path.join(debugDir, `timetree_debug_${month}.png`), fullPage: true });
    await fs.writeFile(path.join(debugDir, `timetree_debug_${month}_network.json`), JSON.stringify(networkLog, null, 2), "utf8");
    await fs.writeFile(
      path.join(debugDir, `timetree_debug_${month}_public_events_captured.json`),
      JSON.stringify(
        publicEventsJson.map((x) => ({ url: x.url, keys: x.parsed && typeof x.parsed === "object" && !Array.isArray(x.parsed) ? Object.keys(x.parsed).slice(0, 40) : [] })),
        null,
        2
      ),
      "utf8"
    );
  }

  await browser.close();

  const normalized = fillStableIds(events);

  const outFile = path.join(process.cwd(), `timetree_export_${month}.json`);
  await fs.writeFile(outFile, JSON.stringify(normalized, null, 2), "utf8");

  // eslint-disable-next-line no-console
  console.log(`Exported ${normalized.length} events to: ${outFile}`);
}

main().catch((e) => {
  // eslint-disable-next-line no-console
  console.error(asErrorMessage(e));
  process.exit(1);
});

function extractPublicCalendarSlug(url) {
  try {
    const u = new URL(url);
    const parts = u.pathname.split("/").filter(Boolean);
    const idx = parts.indexOf("public_calendars");
    if (idx >= 0 && parts[idx + 1]) return parts[idx + 1];
    return "";
  } catch {
    return "";
  }
}

function extractSlugFromLoadedUrl(loadedUrl) {
  return extractPublicCalendarSlug(loadedUrl);
}

function getLocalUtcOffsetSeconds() {
  // JS getTimezoneOffset is minutes behind UTC (e.g. UTC+8 => -480).
  const minutes = -new Date().getTimezoneOffset();
  return minutes * 60;
}

function normalizeToIsoLocalIfPossible(v) {
  const ms = tryParseDateMs(v);
  if (Number.isNaN(ms)) return typeof v === "string" ? v : "";
  return isoLocal(new Date(ms));
}

function extractEventsFromTimeTreePublicEventsPayload(root) {
  // Heuristic extraction tuned for TimeTree public_events payloads.
  // We look for arrays of objects that resemble events (title + start-ish field).
  const out = [];
  const visited = new Set();

  // Fast path: documented-ish shape from captured network payloads:
  // { paging: {...}, public_events: [...] }
  if (root && typeof root === "object" && !Array.isArray(root) && Array.isArray(root.public_events)) {
    for (const ev of root.public_events) {
      if (!ev || typeof ev !== "object") continue;
      const title = String(ev.title ?? ev.summary ?? ev.name ?? "").trim();
      const startRaw = ev.start_time ?? ev.starts_at ?? ev.start_at ?? ev.startAt ?? ev.start?.time ?? ev.start;
      if (!title || !startRaw) continue;
      const endRaw = ev.end_time ?? ev.ends_at ?? ev.end_at ?? ev.endAt ?? ev.end?.time ?? ev.end ?? startRaw;
      const location = String(ev.location ?? ev.place ?? ev.venue ?? "").trim();
      const tags = Array.isArray(ev.tags) ? ev.tags.map(String) : [];
      out.push({
        id: String(ev.id ?? ev.event_id ?? ""),
        title,
        start_time: normalizeToIsoLocalIfPossible(startRaw),
        end_time: normalizeToIsoLocalIfPossible(endRaw),
        tags,
        location,
      });
    }
    return out;
  }

  const looksLikeEventObj = (o) => {
    if (!o || typeof o !== "object" || Array.isArray(o)) return false;
    const title = o.title ?? o.summary ?? o.name;
    if (!title || typeof title !== "string") return false;
    const start =
      o.start_time ??
      o.starts_at ??
      o.start_at ??
      o.startAt ??
      o.start?.time ??
      o.start ??
      o.begin_time ??
      o.beginAt;
    return !!start;
  };

  const walk = (node) => {
    if (!node) return;
    if (typeof node !== "object") return;
    if (visited.has(node)) return;
    visited.add(node);

    if (Array.isArray(node)) {
      if (node.length && node.every((x) => looksLikeEventObj(x))) {
        for (const ev of node) {
          const title = String(ev.title ?? ev.summary ?? ev.name ?? "").trim();
          const startRaw = ev.start_time ?? ev.starts_at ?? ev.start_at ?? ev.startAt ?? ev.start?.time ?? ev.start;
          const endRaw = ev.end_time ?? ev.ends_at ?? ev.end_at ?? ev.endAt ?? ev.end?.time ?? ev.end ?? startRaw;
          const location = String(ev.location ?? ev.place ?? ev.venue ?? "").trim();
          const tags = Array.isArray(ev.tags) ? ev.tags.map(String) : [];
          out.push({
            id: String(ev.id ?? ev.event_id ?? ""),
            title,
            start_time: normalizeToIsoLocalIfPossible(startRaw),
            end_time: normalizeToIsoLocalIfPossible(endRaw),
            tags,
            location,
          });
        }
        return;
      }
      for (const x of node) walk(x);
      return;
    }

    for (const k of Object.keys(node)) walk(node[k]);
  };

  walk(root);
  return out;
}

function normalizeAndFilterMonth({ extractedRaw, start, end }) {
  // Normalize & month-filter.
  const filtered = [];
  for (const e of extractedRaw) {
    const startMs = tryParseDateMs(e.start_time);
    if (Number.isNaN(startMs)) continue;
    if (!withinMonth(startMs, start, end)) continue;

    const startD = new Date(startMs);
    const endMs = tryParseDateMs(e.end_time);
    const endD = Number.isNaN(endMs) ? startD : new Date(endMs);

    const title = String(e.title ?? "").trim();
    if (!title) continue;

    filtered.push({
      id: String(e.id ?? "").trim(),
      title,
      start_time: typeof e.start_time === "string" ? e.start_time : isoLocal(startD),
      end_time: typeof e.end_time === "string" ? e.end_time : isoLocal(endD),
      tags: Array.isArray(e.tags) ? e.tags.map(String).filter(Boolean) : [],
      location: String(e.location ?? "").trim(),
    });
  }

  // De-dupe.
  const seen = new Set();
  const events = [];
  for (const e of filtered) {
    const k = `${e.title}::${String(e.start_time).slice(0, 16)}::${e.location}`;
    if (seen.has(k)) continue;
    seen.add(k);
    events.push(e);
  }

  events.sort((a, b) => String(a.start_time).localeCompare(String(b.start_time)));
  return events;
}

function fillStableIds(events) {
  return events.map((e) => {
    const id = e.id?.trim()
      ? e.id
      : stableEventId({
          title: e.title,
          start_time: e.start_time,
          end_time: e.end_time,
          location: e.location || "",
        });
    return { ...e, id };
  });
}

function monthLabelEn(month) {
  const [y, m] = month.split("-").map((x) => Number(x));
  const names = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  return `${names[m - 1]}, ${y}`;
}

async function ensureMonthVisibleByClickingNav(page, { targetLabel, debug }) {
  const maxClicks = 18;
  let last = "";
  let repeats = 0;
  for (let i = 0; i < maxClicks; i++) {
    let current = await readVisibleMonthLabel(page);
    if (!current) {
      await page.waitForTimeout(400);
      current = await readVisibleMonthLabel(page);
    }
    if (debug) {
      await fs.writeFile(
        path.join(process.cwd(), `timetree_debug_nav_step_${i}.txt`),
        `current: ${current}\ntarget: ${targetLabel}\nurl: ${page.url()}\n`,
        "utf8"
      );
    }
    if (current === targetLabel) return;
    if (!current) return;

    if (current === last) repeats += 1;
    else repeats = 0;
    last = current;
    if (repeats >= 3) return;

    const dir = compareMonthLabels(current, targetLabel) < 0 ? "next" : "prev";
    const clicked = await clickMonthNavByAria(page, { dir, debug });
    if (!clicked) return;
    await page.waitForTimeout(750);
  }
}

async function readVisibleMonthLabel(page) {
  return await page.evaluate(() => {
    const monthToken =
      "(January|February|March|April|May|June|July|August|September|October|November|December)";
    const loose = new RegExp(`\\b${monthToken},\\s*\\d{4}\\b`, "g");

    const blob = (document.body?.innerText || "").replace(/\s+/g, " ").trim();
    if (!blob) return "";

    // Prefer the last month label in the header-ish prefix of the page text.
    // This avoids mis-parsing concatenated UI strings by requiring a word boundary before the month.
    const head = blob.slice(0, 600);
    const matches = [];
    let m;
    while ((m = loose.exec(head))) matches.push(m[0]);
    if (matches.length) return matches[matches.length - 1];

    // Fallback: scan compact elements (still word-boundary safe)
    const strict = new RegExp(`^${monthToken},\\s*\\d{4}$`);
    const candidates = Array.from(document.querySelectorAll("h1,h2,h3,div,span"))
      .map((el) => {
        const raw = (el.textContent || "").replace(/\s+/g, " ").trim();
        const hit = raw.match(loose);
        if (!hit) return null;
        const label = hit[0];
        const r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) return null;
        if (r.top < 0 || r.top > 160) return null;
        return { label, area: r.width * r.height, top: r.top, left: r.left, strictOk: strict.test(raw) };
      })
      .filter(Boolean);

    if (candidates.length) {
      candidates.sort((a, b) => Number(b.strictOk) - Number(a.strictOk) || a.area - b.area || a.top - b.top || a.left - b.left);
      return candidates[0].label;
    }

    return "";
  });
}

function compareMonthLabels(a, b) {
  const parse = (s) => {
    const m = String(s).replace(/\s+/g, " ").trim().match(/^([A-Za-z]+),\s*(\d{4})$/);
    if (!m) return { y: 0, m: 0 };
    const names = {
      January: 1,
      February: 2,
      March: 3,
      April: 4,
      May: 5,
      June: 6,
      July: 7,
      August: 8,
      September: 9,
      October: 10,
      November: 11,
      December: 12,
    };
    return { y: Number(m[2]), m: names[m[1]] || 0 };
  };
  const pa = parse(a);
  const pb = parse(b);
  if (pa.y !== pb.y) return pa.y - pb.y;
  return pa.m - pb.m;
}

async function clickMonthNavByAria(page, { dir, debug }) {
  const name = dir === "next" ? "Next month" : "Previous month";
  const btn = page.getByRole("button", { name, exact: true }).first();
  const count = await btn.count();
  if (!count) return false;
  if (debug) {
    const box = await btn.boundingBox();
    await fs.writeFile(
      path.join(process.cwd(), `timetree_debug_nav_aria_${dir}.json`),
      JSON.stringify({ name, box }, null, 2),
      "utf8"
    );
  }
  await btn.click({ timeout: 10_000 });
  return true;
}

