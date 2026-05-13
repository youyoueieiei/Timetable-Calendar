export function stableIdFromFields(fields) {
  const s = fields.map((x) => String(x ?? "")).join("::");
  return `evt_${fnv1a32(s)}`;
}

function fnv1a32(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = (h + ((h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24))) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

export function toIsoLocalDateTime(value) {
  const v = String(value ?? "").trim();
  if (!v) return "";

  // If already ISO-ish (YYYY-MM-DDTHH:mm...), keep.
  const isoLike = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(v);
  if (isoLike) {
    // Normalize seconds if absent
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(v)) return `${v}:00`;
    return v;
  }

  // Try Date parse; then format to local ISO without timezone suffix.
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return "";
  return formatLocalIso(d);
}

export function formatLocalIso(date) {
  const pad = (n) => String(n).padStart(2, "0");
  const y = date.getFullYear();
  const m = pad(date.getMonth() + 1);
  const d = pad(date.getDate());
  const hh = pad(date.getHours());
  const mm = pad(date.getMinutes());
  const ss = pad(date.getSeconds());
  return `${y}-${m}-${d}T${hh}:${mm}:${ss}`;
}

/** `datetime-local` 的 value（不含秒），由 ISO 本地字串轉換。 */
export function toDatetimeLocalValue(iso) {
  const v = toIsoLocalDateTime(iso);
  if (!v) return "";
  return v.length >= 16 ? v.slice(0, 16) : v;
}

export function formatTimeRange({ startIso, endIso }) {
  const s = new Date(startIso);
  const e = new Date(endIso);
  if (Number.isNaN(s.getTime()) || Number.isNaN(e.getTime())) return "";

  const pad = (n) => String(n).padStart(2, "0");
  const md = `${pad(s.getMonth() + 1)}/${pad(s.getDate())}`;
  const st = `${pad(s.getHours())}:${pad(s.getMinutes())}`;
  const et = `${pad(e.getHours())}:${pad(e.getMinutes())}`;
  const sameDay = s.toDateString() === e.toDateString();
  return sameDay ? `${md} ${st}–${et}` : `${md} ${st} – ${pad(e.getMonth() + 1)}/${pad(e.getDate())} ${et}`;
}

