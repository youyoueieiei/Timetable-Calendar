import { parsePastedEvents } from "../../domain/validate.js";
import {
  addDaysLocal,
  extractPublicCalendarSlug,
  extractPublicEventsArray,
  getLocalUtcOffsetSeconds,
  iterPublicEventWindows,
  mapTimeTreePublicEventToRaw,
  startOfDayLocal,
} from "../../domain/timetreePublicEvents.js";

function asErrorMessage(err) {
  if (err instanceof Error && err.message) return err.message;
  return "Unknown error";
}

export const TimeTreeAdapter = {
  async fetchPublicEventsForRange({ calendarUrl, proxyPrefix, range }) {
    const slug = extractPublicCalendarSlug(calendarUrl);
    if (!slug) throw new Error("無法從 URL 解析 public calendar slug（需要 /public_calendars/<slug>）。");

    const utcOffsetSeconds = getLocalUtcOffsetSeconds();
    const rangeStart = startOfDayLocal(range.start);
    const rangeEnd = startOfDayLocal(range.end);

    const out = [];
    const seen = new Set();

    for (const { fromMs, toMs } of iterPublicEventWindows({ rangeStart, rangeEndInclusive: rangeEnd })) {
      const apiUrl = `https://timetreeapp.com/api/v2/public_calendars/${encodeURIComponent(
        slug
      )}/public_events?from=${fromMs}&to=${toMs}&utc_offset=${utcOffsetSeconds}`;

      const proxiedApiUrl = applyOptionalCorsProxyToTargetUrl({ proxyPrefix, targetUrl: apiUrl });

      let res;
      try {
        res = await fetch(proxiedApiUrl, {
          method: "GET",
          mode: "cors",
          credentials: "omit",
          headers: {
            Accept: "application/json",
          },
        });
      } catch (e) {
        throw new Error(
          [
            "無法抓取 TimeTree public_events（常見原因：CORS / 被瀏覽器擋跨網域請求）。",
            `細節：${asErrorMessage(e)}`,
            "處理方式：在 CORS Proxy 填本機代理（tools 目錄執行 npm run ptm:proxy，網址填 http://localhost:3847/proxy?url=），或改用「貼上匯出」。",
          ].join("\n")
        );
      }

      if (!res.ok) {
        const body = await res.text().catch(() => "");
        throw new Error(`TimeTree public_events 請求失敗：HTTP ${res.status}\n${body.slice(0, 300)}`);
      }

      const payload = await res.json();
      const arr = extractPublicEventsArray(payload);
      for (const ev of arr) {
        const mapped = mapTimeTreePublicEventToRaw(ev);
        if (!mapped) continue;
        const startMs = Date.parse(mapped.start_time);
        if (Number.isNaN(startMs)) continue;
        if (startMs < rangeStart.getTime() || startMs >= addDaysLocal(rangeEnd, 1).getTime()) continue;

        const dedupeKey = `${mapped.title}::${mapped.start_time}::${mapped.location}`;
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);
        out.push(mapped);
      }
    }

    return out;
  },

  async fromSharePageUrlBestEffort({ url, proxyPrefix, range }) {
    // Prefer the same JSON endpoint the web app uses (Network tab: public_events).
    return await TimeTreeAdapter.fetchPublicEventsForRange({ calendarUrl: url, proxyPrefix, range });
  },

  fromPastedText({ text, dateRange }) {
    const anchor =
      dateRange?.start instanceof Date
        ? `${dateRange.start.getFullYear()}-${String(dateRange.start.getMonth() + 1).padStart(2, "0")}-${String(
            dateRange.start.getDate()
          ).padStart(2, "0")}`
        : "";
    return parsePastedEvents({ text, dateRange, fallbackAnchorYmd: anchor });
  },
};

function applyOptionalCorsProxyToTargetUrl({ proxyPrefix, targetUrl }) {
  const p = String(proxyPrefix ?? "").trim();
  if (!p) return targetUrl;
  const encodedTarget = encodeURIComponent(targetUrl);
  if (p.includes("{url}")) return p.replaceAll("{url}", encodedTarget);
  return `${p}${encodedTarget}`;
}

