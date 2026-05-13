import { formatTimeRange, toDatetimeLocalValue } from "../domain/util.js";

export function render({ root, viewModel }) {
  const {
    sources,
    allTags,
    selectedSourceIds,
    selectedTags,
    visibleEvents,
    noteEditorOpenIds,
    calendarEvents,
    userSelections,
    showSelectedOnly,
    summaryText,
    calendarMonth,
    selectedDayYmd,
    timeEditorOpenIds,
  } = viewModel;

  const elSourceFilter = root.getElementById("sourceFilter");
  const elTagFilter = root.getElementById("tagFilter");
  const elGrid = root.getElementById("eventsGrid");
  const elSummary = root.getElementById("summaryText");
  const elFocus = root.getElementById("focusModeToggle");

  if (elFocus) elFocus.checked = !!showSelectedOnly;
  if (elSummary) elSummary.textContent = summaryText;

  if (elSourceFilter) {
    renderMultiSelectPills({
      container: elSourceFilter,
      items: sources.map((s) => ({ id: s.id, label: s.name })),
      selectedIds: selectedSourceIds,
      inputName: "sourceFilter",
      emptyHint: "尚無來源",
    });
  }

  if (elTagFilter) {
    renderMultiSelectPills({
      container: elTagFilter,
      items: allTags.map((t) => ({ id: t, label: t })),
      selectedIds: selectedTags,
      inputName: "tagFilter",
      emptyHint: "尚無標籤",
    });
  }

  if (elGrid) {
    renderEventsGrid({
      container: elGrid,
      events: visibleEvents,
      userSelections,
      timeEditorOpenIds: timeEditorOpenIds ?? new Set(),
      noteEditorOpenIds: noteEditorOpenIds ?? new Set(),
    });
  }
  const sourceNameById = new Map(sources.map((s) => [s.id, s.name]));
  const sourceColorById = buildSourceColorMap(sources);
  renderMonthCalendar({
    root,
    monthAnchor: calendarMonth,
    events: calendarEvents ?? visibleEvents,
    selectedDayYmd,
    sourceNameById,
    sourceColorById,
  });
}

function renderMultiSelectPills({ container, items, selectedIds, inputName, emptyHint }) {
  container.replaceChildren();

  if (!items.length) {
    const div = document.createElement("div");
    div.className = "cardHint";
    div.textContent = emptyHint;
    container.appendChild(div);
    return;
  }

  for (const it of items) {
    const pill = document.createElement("label");
    pill.className = "pill";
    pill.dataset.pillId = it.id;
    pill.dataset.pillGroup = inputName;

    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = selectedIds.has(it.id);
    checkbox.dataset.action = "toggle-pill";
    checkbox.dataset.group = inputName;
    checkbox.dataset.id = it.id;

    const label = document.createElement("div");
    label.className = "pillLabel";
    label.textContent = it.label;

    pill.appendChild(checkbox);
    pill.appendChild(label);

    container.appendChild(pill);
  }
}

function renderEventsGrid({ container, events, userSelections, timeEditorOpenIds, noteEditorOpenIds }) {
  container.replaceChildren();
  const frag = document.createDocumentFragment();
  for (const ev of events) {
    frag.appendChild(renderEventCard(ev, userSelections?.[ev.id] === true, timeEditorOpenIds, noteEditorOpenIds));
  }
  container.appendChild(frag);
}

function renderEventCard(ev, isSelected, timeEditorOpenIds, noteEditorOpenIds) {
  const editorOpen = timeEditorOpenIds.has(ev.id);
  const noteOpen = noteEditorOpenIds.has(ev.id);
  const card = document.createElement("article");
  card.className = `eventCard${isSelected ? " isSelected" : ""}`;
  card.dataset.eventId = ev.id;

  const top = document.createElement("div");
  top.className = "eventTop";

  const body = document.createElement("div");
  body.className = "eventCardBody";

  const time = document.createElement("div");
  time.className = "eventTime";
  time.textContent = formatTimeRange({ startIso: ev.start_time, endIso: ev.end_time });

  const toggleTimeBtn = document.createElement("button");
  toggleTimeBtn.type = "button";
  toggleTimeBtn.className = "btn btnGhost btnCompact eventTimeToggle";
  toggleTimeBtn.textContent = editorOpen ? "收起" : "修改時間";
  toggleTimeBtn.dataset.action = "toggle-time-editor";
  toggleTimeBtn.dataset.eventId = ev.id;
  toggleTimeBtn.setAttribute("aria-expanded", editorOpen ? "true" : "false");

  const toggleNoteBtn = document.createElement("button");
  toggleNoteBtn.type = "button";
  toggleNoteBtn.className = "btn btnGhost btnCompact eventNoteToggle";
  toggleNoteBtn.textContent = noteOpen ? "收起備注" : "備注";
  toggleNoteBtn.dataset.action = "toggle-note-editor";
  toggleNoteBtn.dataset.eventId = ev.id;
  toggleNoteBtn.setAttribute("aria-expanded", noteOpen ? "true" : "false");

  const editWrap = document.createElement("div");
  editWrap.className = "eventTimeEdit";
  // 收起時不掛載 datetime-local（預設完全收起；展開後再建立，避免 hidden 在部分環境仍露出表單 UI）
  if (editorOpen) {
    editWrap.removeAttribute("hidden");

    const startLabel = document.createElement("label");
    startLabel.className = "eventTimeField";
    const startSpan = document.createElement("span");
    startSpan.className = "eventTimeFieldLabel";
    startSpan.textContent = "開始";
    const startIn = document.createElement("input");
    startIn.type = "datetime-local";
    startIn.step = 60;
    startIn.className = "eventTimeInput";
    startIn.dataset.field = "event-start";
    startIn.value = toDatetimeLocalValue(ev.start_time);
    startLabel.appendChild(startSpan);
    startLabel.appendChild(startIn);

    const endLabel = document.createElement("label");
    endLabel.className = "eventTimeField";
    const endSpan = document.createElement("span");
    endSpan.className = "eventTimeFieldLabel";
    endSpan.textContent = "結束";
    const endIn = document.createElement("input");
    endIn.type = "datetime-local";
    endIn.step = 60;
    endIn.className = "eventTimeInput";
    endIn.dataset.field = "event-end";
    endIn.value = toDatetimeLocalValue(ev.end_time);
    endLabel.appendChild(endSpan);
    endLabel.appendChild(endIn);

    const applyBtn = document.createElement("button");
    applyBtn.type = "button";
    applyBtn.className = "btn btnGhost btnCompact eventTimeApply";
    applyBtn.textContent = "套用時間";
    applyBtn.dataset.action = "apply-event-time";
    applyBtn.dataset.eventId = ev.id;

    editWrap.appendChild(startLabel);
    editWrap.appendChild(endLabel);
    editWrap.appendChild(applyBtn);
  } else {
    editWrap.setAttribute("hidden", "");
  }

  const title = document.createElement("div");
  title.className = "eventTitle";
  title.textContent = ev.title;

  body.appendChild(time);
  body.appendChild(editWrap);
  body.appendChild(title);

  const noteText = String(ev?.note ?? "").trim();
  const preview = document.createElement("div");
  preview.className = "eventNotePreview";
  preview.textContent = noteText;
  preview.hidden = !noteText || noteOpen;

  const noteWrap = document.createElement("div");
  noteWrap.className = "eventNoteWrap";
  if (noteOpen) {
    noteWrap.removeAttribute("hidden");

    const ta = document.createElement("textarea");
    ta.className = "eventNoteInput";
    ta.rows = 3;
    ta.placeholder = "輸入備注（2–3 行）";
    ta.dataset.field = "event-note";
    ta.value = noteText;

    const saveBtn = document.createElement("button");
    saveBtn.type = "button";
    saveBtn.className = "btn btnGhost btnCompact eventNoteSave";
    saveBtn.textContent = "保存備注";
    saveBtn.dataset.action = "save-event-note";
    saveBtn.dataset.eventId = ev.id;

    noteWrap.appendChild(ta);
    noteWrap.appendChild(saveBtn);
  } else {
    noteWrap.setAttribute("hidden", "");
  }

  const action = document.createElement("label");
  action.className = "eventAction";

  const checkbox = document.createElement("input");
  checkbox.type = "checkbox";
  checkbox.checked = isSelected;
  checkbox.dataset.action = "toggle-selection";
  checkbox.dataset.eventId = ev.id;

  const actionText = document.createElement("div");
  actionText.className = "eventActionText";
  actionText.textContent = isSelected ? "已選" : "參加";

  action.appendChild(checkbox);
  action.appendChild(actionText);

  const topRight = document.createElement("div");
  topRight.className = "eventTopRight";
  topRight.appendChild(toggleNoteBtn);
  topRight.appendChild(toggleTimeBtn);
  topRight.appendChild(action);

  top.appendChild(body);
  top.appendChild(topRight);

  const meta = document.createElement("div");
  meta.className = "eventMeta";

  if (ev.location) {
    const loc = document.createElement("span");
    loc.className = "chip";
    loc.textContent = ev.location;
    meta.appendChild(loc);
  }

  const tags = Array.isArray(ev.tags) ? ev.tags : [];
  for (const t of tags) {
    const chip = document.createElement("span");
    chip.className = "chip isTag";
    chip.textContent = t;
    meta.appendChild(chip);
  }

  card.appendChild(top);
  // Note is visually under title, but spans full card width.
  if (!preview.hidden) card.appendChild(preview);
  if (!noteWrap.hidden) card.appendChild(noteWrap);
  if (meta.childNodes.length) card.appendChild(meta);

  return card;
}

function renderMonthCalendar({ root, monthAnchor, events, selectedDayYmd, sourceNameById, sourceColorById }) {
  const titleEl = root.getElementById("calTitle");
  const tbodyEl = root.getElementById("calendarGrid");
  if (!titleEl || !tbodyEl) return;

  const anchor = monthAnchor instanceof Date && !Number.isNaN(monthAnchor.getTime()) ? monthAnchor : new Date();
  const y = anchor.getFullYear();
  const m = anchor.getMonth();

  titleEl.textContent = `${y} 年 ${m + 1} 月`;

  const buckets = bucketEventsByLocalDayKey(events);
  const firstOfMonth = new Date(y, m, 1, 0, 0, 0);
  const lastOfMonth = new Date(y, m + 1, 0, 0, 0, 0);
  const leading = mondayIndex(firstOfMonth.getDay()); // 0..6

  const today = new Date();
  const todayKey = localDayKeyFromDate(today);

  /** @type {HTMLElement[]} */
  const cells = [];

  for (let i = 0; i < leading; i++) {
    const d = new Date(y, m, 1 - (leading - i), 0, 0, 0);
    cells.push(renderCalCell({ date: d, muted: true, buckets, todayKey, selectedDayYmd, sourceNameById, sourceColorById }));
  }

  for (let day = 1; day <= lastOfMonth.getDate(); day++) {
    const d = new Date(y, m, day, 0, 0, 0);
    cells.push(renderCalCell({ date: d, muted: false, buckets, todayKey, selectedDayYmd, sourceNameById, sourceColorById }));
  }

  let nextNextMonthDay = 1;
  while (cells.length < 42) {
    const d = new Date(y, m + 1, nextNextMonthDay, 0, 0, 0);
    cells.push(renderCalCell({ date: d, muted: true, buckets, todayKey, selectedDayYmd, sourceNameById, sourceColorById }));
    nextNextMonthDay++;
  }

  tbodyEl.replaceChildren();
  for (let row = 0; row < 6; row++) {
    const tr = document.createElement("tr");
    for (let col = 0; col < 7; col++) {
      tr.appendChild(cells[row * 7 + col]);
    }
    tbodyEl.appendChild(tr);
  }
}

function mondayIndex(sundayBasedDay) {
  // Sun=0 ... Sat=6 -> Mon=0 ... Sun=6
  return (sundayBasedDay + 6) % 7;
}

function localDayKeyFromDate(d) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function bucketEventsByLocalDayKey(events) {
  const map = new Map();
  for (const ev of events) {
    const key = String(ev?.start_time ?? "").slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) continue;
    const ms = Date.parse(`${key}T00:00:00`);
    if (Number.isNaN(ms)) continue;
    const arr = map.get(key) ?? [];
    arr.push(ev);
    map.set(key, arr);
  }
  for (const [k, arr] of map.entries()) {
    arr.sort((a, b) => String(a.start_time).localeCompare(String(b.start_time)));
    map.set(k, arr);
  }
  return map;
}

function renderCalCell({ date, muted, buckets, todayKey, selectedDayYmd, sourceNameById, sourceColorById }) {
  const key = localDayKeyFromDate(date);
  const list = buckets.get(key) ?? [];

  const td = document.createElement("td");
  td.className = `calCellWrap${selectedDayYmd === key ? " isPicked" : ""}`;
  td.dataset.action = "pick-day";
  td.dataset.ymd = key;

  const inner = document.createElement("div");
  inner.className = `calCell${muted ? " isMuted" : ""}${!muted && key === todayKey ? " isToday" : ""}${
    selectedDayYmd === key ? " isPicked" : ""
  }`;

  const num = document.createElement("div");
  num.className = "calDayNum";
  num.textContent = String(date.getDate());

  const dots = document.createElement("div");
  dots.className = "calDots";

  const byMarker = groupEventsByMarkerKey(list, sourceColorById);
  const markerKeys = [...byMarker.keys()];
  markerKeys.sort((a, b) => (byMarker.get(b)?.length ?? 0) - (byMarker.get(a)?.length ?? 0));

  const maxDots = 5;
  for (let i = 0; i < Math.min(maxDots, markerKeys.length); i++) {
    const key2 = markerKeys[i];
    const evs = byMarker.get(key2) ?? [];
    const dot = document.createElement("span");
    dot.className = "calDot";
    const color = key2 || "rgba(37, 99, 235, 0.75)";
    dot.style.background = color;
    const label = inferMarkerLabel(evs, sourceNameById, sourceColorById);
    dot.title = `${label}：${evs.length} 個`;
    dots.appendChild(dot);
  }
  if (markerKeys.length > maxDots) {
    const more = document.createElement("div");
    more.className = "calMore";
    const remaining = markerKeys.slice(maxDots).reduce((sum, k) => sum + (byMarker.get(k)?.length ?? 0), 0);
    more.textContent = `+${remaining}`;
    dots.appendChild(more);
  }

  inner.appendChild(num);
  if (list.length) inner.appendChild(dots);
  td.appendChild(inner);
  return td;
}

function groupEventsByMarkerKey(events, sourceColorById) {
  const map = new Map();
  for (const ev of events) {
    const custom = String(ev?.marker_color ?? "").trim();
    const fallback = sourceColorById?.get?.(String(ev?.source_id ?? "").trim()) || "";
    const key = custom || fallback || "rgba(37, 99, 235, 0.75)";
    const arr = map.get(key) ?? [];
    arr.push(ev);
    map.set(key, arr);
  }
  return map;
}

function inferMarkerLabel(evs, sourceNameById, sourceColorById) {
  // If all events share same source and none uses custom color, show source name.
  let sid = "";
  let allSameSource = true;
  let anyCustom = false;
  for (const ev of evs) {
    const cur = String(ev?.source_id ?? "").trim();
    if (!sid) sid = cur;
    if (cur !== sid) allSameSource = false;
    if (String(ev?.marker_color ?? "").trim()) anyCustom = true;
  }
  if (allSameSource && sid && !anyCustom) return sourceNameById?.get?.(sid) || "Unknown source";
  return anyCustom ? "自訂標記" : "多來源";
}

function buildSourceColorMap(sources) {
  const map = new Map();
  for (const s of sources) {
    map.set(s.id, stableColorFromString(s.id));
  }
  return map;
}

function stableColorFromString(str) {
  // FNV-1a 32-bit
  let h = 0x811c9dc5;
  const s = String(str ?? "");
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = (h + ((h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24))) >>> 0;
  }
  const hue = h % 360;
  // Saturation/Lightness tuned for small dots on white background.
  return `hsl(${hue} 70% 45%)`;
}

