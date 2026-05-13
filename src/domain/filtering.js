export function deriveAllTags(events) {
  const set = new Set();
  for (const e of events) {
    if (!e?.tags) continue;
    for (const t of e.tags) {
      const s = String(t).trim();
      if (s) set.add(s);
    }
  }
  return [...set].sort((a, b) => a.localeCompare(b));
}

export function applyFilters({ events, userSelections, selectedSourceIds, selectedTags, showSelectedOnly }) {
  const sourceSet = selectedSourceIds?.size ? selectedSourceIds : null;
  const tagSet = selectedTags?.size ? selectedTags : null;

  const out = [];
  for (const e of events) {
    if (!e) continue;

    if (sourceSet && !sourceSet.has(e.source_id)) continue;

    if (tagSet) {
      const tags = Array.isArray(e.tags) ? e.tags : [];
      const hasAny = tags.some((t) => tagSet.has(String(t)));
      if (!hasAny) continue;
    }

    if (showSelectedOnly && userSelections?.[e.id] !== true) continue;

    out.push(e);
  }

  out.sort((a, b) => String(a.start_time).localeCompare(String(b.start_time)));
  return out;
}

