import fs from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
import net from "node:net";
import { chromium } from "playwright";

const PTM_STORAGE_KEY = "ptm_state_v1";
const PTM_STORAGE_BAK_KEY = `${PTM_STORAGE_KEY}__bak`;

function getArg(name) {
  const idx = process.argv.indexOf(name);
  if (idx < 0) return "";
  return String(process.argv[idx + 1] ?? "");
}

function must(v, msg) {
  if (!v) throw new Error(msg);
  return v;
}

function uid(prefix) {
  return `${prefix}_${Math.random().toString(16).slice(2)}_${Date.now().toString(16)}`;
}

function extractPublicCalendarSlug(calendarUrl) {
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

async function fileExists(p) {
  try {
    await fs.stat(p);
    return true;
  } catch {
    return false;
  }
}

async function pickFreePort() {
  return await new Promise((resolve, reject) => {
    const s = net.createServer();
    s.unref();
    s.on("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const addr = s.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      s.close(() => resolve(port));
    });
  });
}

async function tryImportChildProcess(cmd, args, opts) {
  const { default: cp } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const execFile = promisify(cp.execFile);
  try {
    await execFile(cmd, args, { ...opts, windowsHide: true });
    return true;
  } catch {
    return false;
  }
}

async function startStaticServer({ cwd, port }) {
  // Prefer `py` on Windows, fall back to `python`.
  const tryPy = await tryImportChildProcess("py", ["-m", "http.server", String(port)], { cwd });
  if (tryPy) {
    return { cmd: "py", args: ["-m", "http.server", String(port)], child: null };
  }
  const child = spawn("python", ["-m", "http.server", String(port)], {
    cwd,
    stdio: "ignore",
    detached: true,
    windowsHide: true,
  });
  child.unref();
  return { cmd: "python", args: ["-m", "http.server", String(port)], child };
}

async function waitForHttpOk(url, { timeoutMs }) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url, { method: "GET" });
      if (res.ok) return;
    } catch {
      // ignore
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for dev server: ${url}`);
}

function mergeIntoPersistedState({ prev, source, events }) {
  const next = {
    sources: Array.isArray(prev.sources) ? [...prev.sources] : [],
    events: Array.isArray(prev.events) ? [...prev.events] : [],
    user_selections: prev.user_selections && typeof prev.user_selections === "object" ? { ...prev.user_selections } : {},
  };

  // Replace prior import for the same logical source (same display name).
  const dupIdx = next.sources.findIndex((s) => s && s.name === source.name);
  if (dupIdx >= 0) {
    const oldId = next.sources[dupIdx].id;
    const removedEventIds = next.events.filter((e) => e && e.source_id === oldId).map((e) => e.id);
    next.sources.splice(dupIdx, 1);
    next.events = next.events.filter((e) => e && e.source_id !== oldId);
    for (const id of removedEventIds) delete next.user_selections[id];
  }

  next.sources.push(source);
  for (const ev of events) {
    next.events.push(ev);
    if (next.user_selections[ev.id] === undefined) next.user_selections[ev.id] = false;
  }

  return next;
}

async function main() {
  const exportFile = must(getArg("--file"), "Missing --file path to timetree_export_YYYY-MM.json");
  const calendarUrl = getArg("--calendarUrl") || "https://timetreeapp.com/public_calendars/tenrin_schedule?locale=en";
  const month = must(getArg("--month"), "Missing --month YYYY-MM");

  const originArg = getArg("--origin").trim();
  const slug = extractPublicCalendarSlug(calendarUrl) || "timetree";

  const absExport = path.isAbsolute(exportFile) ? exportFile : path.join(process.cwd(), exportFile);
  if (!(await fileExists(absExport))) throw new Error(`Export file not found: ${absExport}`);

  const raw = await fs.readFile(absExport, "utf8");
  const events = JSON.parse(raw);
  if (!Array.isArray(events)) throw new Error("Export JSON must be an array of events.");

  const projectRoot = path.resolve(path.join(process.cwd(), ".."));

  const preferredPort = Number(getArg("--port") || "0") || 0;
  let port = preferredPort > 0 ? preferredPort : 0;
  let origin = originArg;

  // Start (or assume) static server for the SPA so LocalStorage origin matches what you open in browser.
  let spawnedServer = false;
  try {
    if (!origin) {
      port = port > 0 ? port : 5173;
      // Most users run `py -m http.server 5173` and open `http://localhost:5173`.
      origin = port === 5173 ? `http://localhost:${port}` : `http://127.0.0.1:${port}`;
    }
    await fetch(`${origin}/`, { method: "GET" });
  } catch {
    if (!origin) {
      port = preferredPort > 0 ? preferredPort : await pickFreePort();
      origin = port === 5173 ? `http://localhost:${port}` : `http://127.0.0.1:${port}`;
    } else if (port <= 0) {
      try {
        const u = new URL(origin);
        port = u.port ? Number(u.port) : u.protocol === "https:" ? 443 : 80;
      } catch {
        port = 5173;
      }
    }
    await startStaticServer({ cwd: projectRoot, port });
    spawnedServer = true;
    await waitForHttpOk(`${origin}/`, { timeoutMs: 8000 });
  }

  const sourceName = getArg("--sourceName") || `TimeTree ${slug} (${month})`;
  const source = { id: uid("src"), name: sourceName, url: calendarUrl };

  // Namespace ids to reduce collision risk across different imports.
  const namespaced = events.map((e) => {
    const origId = String(e?.id ?? "").trim();
    const id = origId ? `tt_${slug}_${month}_${origId}` : uid("evt");
    return {
      ...e,
      id,
      source_id: source.id,
    };
  });

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(`${origin}/`, { waitUntil: "domcontentloaded", timeout: 60_000 });

  const prev = await page.evaluate((key) => {
    const raw = localStorage.getItem(key);
    if (!raw) return { sources: [], events: [], user_selections: {} };
    try {
      const parsed = JSON.parse(raw);
      return {
        sources: Array.isArray(parsed.sources) ? parsed.sources : [],
        events: Array.isArray(parsed.events) ? parsed.events : [],
        user_selections: parsed.user_selections && typeof parsed.user_selections === "object" ? parsed.user_selections : {},
      };
    } catch {
      return { sources: [], events: [], user_selections: {} };
    }
  }, PTM_STORAGE_KEY);

  const merged = mergeIntoPersistedState({ prev, source, events: namespaced });
  await page.evaluate(
    ({ key, bakKey, state }) => {
      const payload = JSON.stringify(state);
      localStorage.setItem(key, payload);
      try {
        localStorage.setItem(bakKey, payload);
      } catch {
        // best-effort mirror for SPA recovery
      }
    },
    { key: PTM_STORAGE_KEY, bakKey: PTM_STORAGE_BAK_KEY, state: merged }
  );

  await browser.close();

  // eslint-disable-next-line no-console
  console.log(
    [
      "Applied export into SPA LocalStorage.",
      `origin=${origin}`,
      `sources=${merged.sources.length}`,
      `events=${merged.events.length}`,
      `imported=${namespaced.length}`,
      spawnedServer ? "(started temporary static server)" : "(reused existing server)",
    ].join(" | ")
  );
}

main().catch((e) => {
  // eslint-disable-next-line no-console
  console.error(String(e?.message ?? e));
  process.exit(1);
});
