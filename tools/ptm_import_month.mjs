import { spawnSync } from "node:child_process";
import path from "node:path";

function getArg(name) {
  const idx = process.argv.indexOf(name);
  if (idx < 0) return "";
  return String(process.argv[idx + 1] ?? "");
}

function must(v, msg) {
  if (!v) throw new Error(msg);
  return v;
}

function runNode(scriptRelative, extraArgs) {
  const script = path.join(process.cwd(), scriptRelative);
  const res = spawnSync(process.execPath, [script, ...extraArgs], { stdio: "inherit" });
  if (res.status !== 0) process.exit(res.status ?? 1);
}

async function main() {
  const calendarUrl = getArg("--url") || "https://timetreeapp.com/public_calendars/tenrin_schedule?locale=en";
  const month = must(getArg("--month"), "Missing --month YYYY-MM");
  const origin = getArg("--origin").trim();
  const port = getArg("--port").trim();
  const sourceName = getArg("--sourceName").trim();

  const outFile = path.join(process.cwd(), `timetree_export_${month}.json`);

  runNode("./timetree_month_export.mjs", ["--url", calendarUrl, "--month", month]);

  const applyArgs = ["--file", outFile, "--month", month, "--calendarUrl", calendarUrl];
  if (origin) applyArgs.push("--origin", origin);
  if (port) applyArgs.push("--port", port);
  if (sourceName) applyArgs.push("--sourceName", sourceName);

  runNode("./ptm_apply_export.mjs", applyArgs);
}

main().catch((e) => {
  // eslint-disable-next-line no-console
  console.error(String(e?.message ?? e));
  process.exit(1);
});
