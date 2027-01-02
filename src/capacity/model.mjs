// PLAN16 A22 — багцын `capacity:` (manifest.yaml) → тооцоолсон ачаалал. Цэвэр функц: ачаалал үүсгэгч (scripts/load/capacity.mjs),
// `bj capacity`, профайлын санал (A29) нэг тооцоо хэрэглэнэ. Домэйнгүй.
export const DEFAULTS = { peakHourShare: 0.15, reserve: 3, saveMs: 500, lagSeconds: 60, reportMs: 3000 };
const num = (v, d = 0) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Number(v) : d);
export const round = (v, n = 2) => Math.round(v * 10 ** n) / 10 ** n;

export function loadOf(capacity) {
  const c = capacity ?? {}, share = num(c.peakHourShare, DEFAULTS.peakHourShare), reserve = num(c.reserve, DEFAULTS.reserve);
  const documents = (c.documents ?? []).map((d) => {
    const lines = Object.values(d.lines ?? {}).reduce((a, n) => a + num(n), 0), perDay = num(d.perDay);
    return { table: d.table, transition: d.transition ?? null, perDay, lines, rowsPerDay: perDay * (1 + lines), average: perDay / 86400, peak: perDay * share / 3600, target: perDay * share / 3600 * reserve };
  });
  const sum = (k) => documents.reduce((a, d) => a + d[k], 0), years = num(c.retentionYears);
  return {
    nodes: num(c.nodes?.count ?? c.nodes, 1), nodeTable: c.nodes?.table ?? null, devices: num(c.devices), documents,
    perDay: sum('perDay'), rowsPerDay: sum('rowsPerDay'), peak: round(sum('peak')), target: round(sum('target')),
    perYear: sum('perDay') * 365, stored: years ? sum('rowsPerDay') * 365 * years : null,
    goals: { saveMs: num(c.goals?.saveMs, DEFAULTS.saveMs), lagSeconds: num(c.goals?.lagSeconds, DEFAULTS.lagSeconds), reportMs: num(c.goals?.reportMs, DEFAULTS.reportMs) },
  };
}

// Багцын загвартай тулгах: хүснэгт, мөрийн хүснэгт, шилжилт. tables: Map(нэр → {columns}), transitions: (хүснэгт) → [товч]
export function checkCapacity(capacity, { hasTable, transitionsOf }) {
  const out = [], c = capacity ?? {}, bad = (code, message) => out.push({ code, message });
  if (c.nodes?.table && !hasTable(c.nodes.table)) bad('capacity_table', `capacity.nodes: «${c.nodes.table}» хүснэгт алга`);
  (c.documents ?? []).forEach((d, i) => {
    const at = `capacity.documents[${i}]`;
    if (!hasTable(d?.table)) { bad('capacity_table', `${at}: «${d?.table}» хүснэгт алга`); return; }
    for (const t of Object.keys(d.lines ?? {})) if (!hasTable(t)) bad('capacity_table', `${at}.lines: «${t}» хүснэгт алга`);
    const tr = transitionsOf(d.table);
    if (d.transition && tr && !tr.includes(d.transition)) bad('capacity_transition', `${at}: «${d.table}»-д «${d.transition}» шилжилт алга`);
  });
  return out;
}
