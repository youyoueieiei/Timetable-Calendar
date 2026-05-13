import { stableIdFromFields, toIsoLocalDateTime } from "./util.js";

export function normalizeImportedEvents({ sourceId, rawEvents }) {
  if (!Array.isArray(rawEvents)) throw new Error("Imported events must be an array.");

  const out = [];
  for (const r of rawEvents) {
    if (!r || typeof r !== "object") continue;

    const title = String(r.title ?? "").trim();
    if (!title) continue;

    const start_time = toIsoLocalDateTime(r.start_time);
    const end_time = toIsoLocalDateTime(r.end_time ?? r.start_time);
    if (!start_time || !end_time) continue;

    const location = String(r.location ?? "").trim();
    const tags = Array.isArray(r.tags) ? r.tags.map((t) => String(t).trim()).filter(Boolean) : [];

    const id =
      (typeof r.id === "string" && r.id.trim()) ||
      stableIdFromFields([title, start_time, end_time, location, tags.join("|")]);

    out.push({
      id,
      source_id: sourceId,
      title,
      start_time,
      end_time,
      tags,
      location,
    });
  }

  return out;
}

export function parsePastedEvents({ text, date, dateRange, fallbackAnchorYmd }) {
  const t = stripBom(String(text ?? "").trim());
  if (!t) throw new Error("貼上內容是空的。");

  // JSON：檔案常有尾端換行，不能用 endsWith("]")；也支援 { "public_events": [...] }（TimeTree API 形狀）
  if (t.startsWith("[") || t.startsWith("{")) {
    try {
      const parsed = JSON.parse(t);
      const arr = extractRawEventsArrayFromImportJson(parsed);
      if (!arr) {
        throw new Error('JSON 需為事件陣列 [...]，或含有 "public_events" / "events" 陣列欄位的物件。');
      }
      if (!arr.length) {
        throw new Error("JSON 內事件陣列是空的。");
      }
      const filtered = filterRawEventsByLocalRange(arr, dateRange);
      if (dateRange?.start && dateRange?.end && arr.length > 0 && filtered.length === 0) {
        const hint = describeEventDateRangeHint(arr);
        throw new Error(
          `所選「抓取範圍」內沒有任何活動。此檔內日期約在：${hint}。請改選「日期範圍」包住這些日期，或改用「當月」到含資料的月份。`
        );
      }
      if (!filtered.length) {
        throw new Error("JSON 內沒有可匯入的活動（或缺少 title / start_time）。");
      }
      return filtered;
    } catch (e) {
      if (e instanceof SyntaxError) {
        // 不是合法 JSON，交給下方 CSV/文字流程
      } else {
        throw e;
      }
    }
  }

  // Prefer CSV/TSV with header row.
  const lines = t.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) throw new Error("貼上內容是空的。");

  const anchorYmd = String(date ?? fallbackAnchorYmd ?? "").trim();

  const delimiter = detectDelimiter(lines[0]);
  if (delimiter) {
    const parsed = parseDelimited({ lines, delimiter, date: anchorYmd });
    if (parsed.length) {
      const filtered = filterRawEventsByLocalRange(parsed, dateRange);
      if (!filtered.length) {
        throw new Error("解析到的內容在指定日期範圍內沒有任何 events。");
      }
      return filtered;
    }
  }

  // Fallback: parse as free-form lines, best effort.
  const fallback = parseFreeFormLines({ lines, date: anchorYmd });
  if (fallback.length) {
    const filtered = filterRawEventsByLocalRange(fallback, dateRange);
    if (!filtered.length) {
      throw new Error("解析到的內容在指定日期範圍內沒有任何 events。");
    }
    return filtered;
  }

  throw new Error("無法解析貼上內容。建議使用 CSV/TSV、JSON 陣列，或更規則的文字列表。");
}

function stripBom(s) {
  return s.replace(/^\uFEFF/, "");
}

export function extractRawEventsArrayFromImportJson(parsed) {
  if (Array.isArray(parsed)) return parsed;
  if (parsed && typeof parsed === "object") {
    if (Array.isArray(parsed.public_events)) return parsed.public_events;
    if (Array.isArray(parsed.events)) return parsed.events;
  }
  return null;
}

function describeEventDateRangeHint(rawEvents) {
  let min = Infinity;
  let max = -Infinity;
  for (const r of rawEvents) {
    if (!r || typeof r !== "object") continue;
    const st = String(r.start_time ?? "").trim();
    const ms = Date.parse(st);
    if (Number.isNaN(ms)) continue;
    if (ms < min) min = ms;
    if (ms > max) max = ms;
  }
  if (min === Infinity) return "（無法從 start_time 判斷）";
  const a = new Date(min);
  const b = new Date(max);
  const key = (d) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const ka = key(a);
  const kb = key(b);
  return ka === kb ? ka : `${ka} ~ ${kb}`;
}

function filterRawEventsByLocalRange(rawEvents, dateRange) {
  if (!dateRange?.start || !dateRange?.end) return rawEvents;
  const startMs = startOfLocalDayMs(dateRange.start);
  const endExclusiveMs = addLocalDaysMs(startOfLocalDayMs(dateRange.end), 1);
  const out = [];
  for (const r of rawEvents) {
    if (!r || typeof r !== "object") continue;
    const st = String(r.start_time ?? "").trim();
    const ms = Date.parse(st);
    if (Number.isNaN(ms)) continue;
    if (ms < startMs || ms >= endExclusiveMs) continue;
    out.push(r);
  }
  return out;
}

function startOfLocalDayMs(d) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0).getTime();
}

function addLocalDaysMs(ms, days) {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days, 0, 0, 0).getTime();
}

function detectDelimiter(line) {
  if (line.includes("\t")) return "\t";
  // crude: comma separated with multiple commas
  const commas = (line.match(/,/g) ?? []).length;
  if (commas >= 2) return ",";
  return null;
}

function parseDelimited({ lines, delimiter, date }) {
  const rows = lines.map((l) => splitRow(l, delimiter));
  if (!rows.length) return [];

  const header = rows[0].map((h) => h.toLowerCase().trim());
  const hasTitle = header.includes("title") || header.includes("summary") || header.includes("name");
  const hasStart = header.includes("start_time") || header.includes("start") || header.includes("begin");
  if (!hasTitle || !hasStart) {
    // Not a header row; treat all as rows with assumed columns.
    return parseNoHeaderRows({ rows, date });
  }

  const idx = {
    title: pickIndex(header, ["title", "summary", "name"]),
    start: pickIndex(header, ["start_time", "start", "begin"]),
    end: pickIndex(header, ["end_time", "end", "finish"]),
    location: pickIndex(header, ["location", "place", "where"]),
    tags: pickIndex(header, ["tags", "tag", "category"]),
    day: pickIndex(header, ["date", "day"]),
  };

  const out = [];
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    const rowDay = idx.day >= 0 ? (r[idx.day] ?? "").trim() : "";
    if (date && rowDay && !sameDate(rowDay, date)) continue;

    const title = (r[idx.title] ?? "").trim();
    const startRaw = (r[idx.start] ?? "").trim();
    if (!title || !startRaw) continue;

    const endRaw = idx.end >= 0 ? (r[idx.end] ?? "").trim() : "";
    const location = idx.location >= 0 ? (r[idx.location] ?? "").trim() : "";
    const tags = idx.tags >= 0 ? splitTags((r[idx.tags] ?? "").trim()) : [];

    const start_time = toIsoLocalDateTime(joinDateTime({ date, timeOrIso: startRaw }));
    const end_time = toIsoLocalDateTime(joinDateTime({ date, timeOrIso: endRaw || startRaw }));
    if (!start_time || !end_time) continue;

    out.push({ id: "", title, start_time, end_time, location, tags });
  }
  return out;
}

function parseNoHeaderRows({ rows, date }) {
  // Assume: start, end, title, location, tags?
  const out = [];
  for (const r of rows) {
    if (r.length < 2) continue;
    const startRaw = (r[0] ?? "").trim();
    const title = (r[2] ?? r[1] ?? "").trim();
    if (!startRaw || !title) continue;
    const endRaw = (r[1] ?? "").trim();
    const location = (r[3] ?? "").trim();
    const tags = r[4] ? splitTags(String(r[4])) : [];

    const start_time = toIsoLocalDateTime(joinDateTime({ date, timeOrIso: startRaw }));
    const end_time = toIsoLocalDateTime(joinDateTime({ date, timeOrIso: endRaw || startRaw }));
    if (!start_time || !end_time) continue;
    out.push({ id: "", title, start_time, end_time, location, tags });
  }
  return out;
}

function parseFreeFormLines({ lines, date }) {
  // Examples supported:
  // - 09:00-10:30 Python 基礎入門 @ Room A [Workshop, Beginner]
  // - 09:00 Python 基礎入門 (Room A) #Workshop #Beginner
  const out = [];
  for (const line of lines) {
    const m = line.match(/^(\d{1,2}:\d{2})(?:\s*-\s*(\d{1,2}:\d{2}))?\s+(.+)$/);
    if (!m) continue;
    const start = m[1];
    const end = m[2] || m[1];
    let rest = m[3].trim();

    let location = "";
    const atIdx = rest.lastIndexOf("@");
    if (atIdx >= 0) {
      location = rest.slice(atIdx + 1).trim();
      rest = rest.slice(0, atIdx).trim();
    }

    const bracketTags = rest.match(/\[(.+?)\]\s*$/);
    let tags = [];
    if (bracketTags?.[1]) {
      tags = splitTags(bracketTags[1]);
      rest = rest.replace(/\[(.+?)\]\s*$/, "").trim();
    } else {
      const hashTags = [...rest.matchAll(/#([^\s#]+)/g)].map((x) => x[1]);
      if (hashTags.length) {
        tags = hashTags.map((x) => x.trim()).filter(Boolean);
        rest = rest.replace(/#([^\s#]+)/g, "").trim();
      }
    }

    const title = rest;
    if (!title) continue;

    const start_time = toIsoLocalDateTime(joinDateTime({ date, timeOrIso: start }));
    const end_time = toIsoLocalDateTime(joinDateTime({ date, timeOrIso: end }));
    if (!start_time || !end_time) continue;

    out.push({ id: "", title, start_time, end_time, location, tags });
  }
  return out;
}

function pickIndex(header, keys) {
  for (const k of keys) {
    const idx = header.indexOf(k);
    if (idx >= 0) return idx;
  }
  return -1;
}

function splitRow(line, delimiter) {
  // Minimal CSV/TSV splitting (handles simple quoted cells).
  const out = [];
  let cur = "";
  let quoted = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (quoted && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        quoted = !quoted;
      }
      continue;
    }
    if (!quoted && ch === delimiter) {
      out.push(cur);
      cur = "";
      continue;
    }
    cur += ch;
  }
  out.push(cur);
  return out;
}

function splitTags(raw) {
  return raw
    .split(/[,|/]/g)
    .map((s) => s.trim())
    .filter(Boolean);
}

function joinDateTime({ date, timeOrIso }) {
  const v = String(timeOrIso ?? "").trim();
  if (!v) return "";
  if (v.includes("T")) return v;
  if (date && /^\d{1,2}:\d{2}$/.test(v)) return `${date}T${v}:00`;
  return v;
}

function sameDate(a, b) {
  // Accept "YYYY-MM-DD" or ISO.
  const da = String(a).slice(0, 10);
  const db = String(b).slice(0, 10);
  return da === db;
}

