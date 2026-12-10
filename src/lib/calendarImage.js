// Renders the installation calendar to a PNG — a clean, slide-ready snapshot
// (company events/holidays, team time off, every location's phases) over a
// chosen month range. Drawn straight onto a canvas rather than screenshotting
// the live grid, so it's crisp and always light-themed. The width adapts to
// the content so the image always comes out ~2:1 — the shape of a slide's
// body under its title — instead of a tall strip that shrinks when fitted.
import { addDays, addMonths, buildWeekendBands, diffDays, formatShort, hexToRgba, parseDate, todayStart } from "./dateUtils";
import { formatArr, totalArr } from "./dealAmount";

const OUT_W = 3800;           // target exported pixel width (crisp on a projector)
const ASPECT = 2;             // target width : height
const MIN_W = 1000;           // few rows → narrower canvas → everything reads bigger
const MAX_W = 2800;
const QUARTER_H = 24;
const MONTH_H = 32;
const HEADER_H = QUARTER_H + MONTH_H;
const LANE_H = 24;            // events / time off
const BAR_H = 19;
const ROW_PAD = 7;
const LOC_LANE_H = 30;        // location phases
const LOC_BAR_H = 24;
const LOC_PAD = 8;
const LOC_MIN_H = 50;

const C = {
  ink: "#111114", slate300: "#99999e", slate400: "#737378", slate500: "#4a4a50",
  c100: "#f0efee", c200: "#e4e3e2", c300: "#d5d3d2", beacon: "#3e8bff", beacon700: "#2453a5",
  white: "#ffffff", band: "#f7f6f5", mint: "#00ffe0",
};
const FONT = "Manrope, ui-sans-serif, system-ui, sans-serif";
const font = (w, px) => `${w} ${px}px ${FONT}`;
const F = {
  event: font(600, 13), ooo: font(600, 12), phase: font(600, 13),
  name: font(700, 15), group: font(700, 11), place: font(500, 12),
  arr: font(700, 13), sales: font(500, 12), section: font(700, 11),
  month: font(700, 14), quarter: font(700, 11), updated: font(600, 11),
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// "2026-12" → Date(2026, 11, 1)
export const monthKeyToDate = (key) => {
  const [y, m] = key.split("-").map(Number);
  return new Date(y, m - 1, 1);
};
export const dateToMonthKey = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;

// default range: this month → the end of next quarter
export function defaultCalendarRange(today = new Date()) {
  const start = new Date(today.getFullYear(), today.getMonth(), 1);
  const nextQ = Math.floor(today.getMonth() / 3) * 3 + 3;          // first month of next quarter
  const end = new Date(today.getFullYear(), nextQ + 2, 1);          // its last month
  return { startMonth: dateToMonthKey(start), endMonth: dateToMonthKey(end) };
}

function roundRect(ctx, x, y, w, h, r) {
  const rr = Math.min(r, h / 2, w / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

function ellipsize(ctx, text, maxW) {
  if (maxW <= 0) return "";
  if (ctx.measureText(text).width <= maxW) return text;
  let t = text;
  while (t.length > 1 && ctx.measureText(t + "…").width > maxW) t = t.slice(0, -1);
  return t.length > 1 ? t + "…" : "";
}

// First-fit lanes. `key` gives each item's [start, end) extent: for phases
// that's their DATES, so phases only stack when they truly overlap (a short
// phase's label just gets trimmed to the room it has); for events/time off
// it's the bar plus its label, so every holiday name stays readable.
function packLanes(items, key) {
  const laneEnds = [];
  for (const it of [...items].sort((a, b) => key(a)[0] - key(b)[0])) {
    const [s, e] = key(it);
    let lane = laneEnds.findIndex((end) => end <= s + 0.01);
    if (lane === -1) { lane = laneEnds.length; laneEnds.push(0); }
    laneEnds[lane] = e;
    it.lane = lane;
  }
  return Math.max(laneEnds.length, 1);
}

// room for an outside label: up to the next bar in the same lane
function labelRoom(items) {
  const byLane = new Map();
  items.forEach((it) => { if (!byLane.has(it.lane)) byLane.set(it.lane, []); byLane.get(it.lane).push(it); });
  byLane.forEach((list) => {
    list.sort((a, b) => a.bx0 - b.bx0);
    list.forEach((it, i) => { it.nextX = list[i + 1]?.bx0 ?? Infinity; });
  });
}

const rowH = (lanes, laneH, barH, pad) => lanes * laneH - (laneH - barH) + pad * 2;

export async function renderCalendarImage({ locations = [], groups = [], team = [], companyEvents = [], startMonth, endMonth, includeTimeOff = true, includeInternal = true }) {
  try { await document.fonts?.ready; } catch { /* draw with fallbacks */ }

  const meas = document.createElement("canvas").getContext("2d");
  const textW = (f, t) => { meas.font = f; return meas.measureText(t).width; };

  const rangeStart = monthKeyToDate(startMonth);
  const rangeEnd = addMonths(monthKeyToDate(endMonth), 1);           // exclusive
  const totalDays = Math.max(diffDays(rangeStart, rangeEnd), 1);
  const inRange = (s, eEx) => s && eEx && eEx > rangeStart && s < rangeEnd;

  const teamById = Object.fromEntries(team.map((t) => [t.id, t]));
  const groupByName = new Map();
  groups.forEach((g) => g.memberNames?.forEach((n) => groupByName.set(n, g)));

  // ── content that doesn't depend on the image width
  const eventSrc = companyEvents
    .map((e) => ({ ...e, label: e.name || "Event", s: parseDate(e.start), eEx: e.end ? addDays(parseDate(e.end), 1) : null }))
    .filter((e) => inRange(e.s, e.eEx));
  const oooSrc = includeTimeOff
    ? team.flatMap((m) => (m.timeOff || []).map((t) => ({
        ...t, color: m.color, label: `${m.initials}: ${t.reason || "OOO"}`,
        s: parseDate(t.start), eEx: t.end ? addDays(parseDate(t.end), 1) : null,
      }))).filter((t) => inRange(t.s, t.eEx))
    : [];

  const locRows = locations
    .map((loc) => {
      const items = (loc.phases || [])
        .map((p) => ({ ...p, label: p.label || "Phase", s: parseDate(p.start), eEx: parseDate(p.end) }))
        .filter((p) => inRange(p.s, p.eEx) && p.eEx > p.s);
      if (!items.length) return null;
      const dayKey = (p) => [diffDays(rangeStart, p.s), diffDays(rangeStart, p.eEx)];
      const lanes = packLanes(items, dayKey);
      return { loc, items, lanes, h: Math.max(LOC_MIN_H, rowH(lanes, LOC_LANE_H, LOC_BAR_H, LOC_PAD)) };
    })
    .filter(Boolean);

  // ARR + sales person (right side of each label). A group's ARR shows once,
  // as the group total, on its topmost row in the image — same as the grid.
  const shownGroups = new Set();
  for (const row of locRows) {
    row.group = groupByName.get(row.loc.name) || null;
    row.arr = ""; row.sales = "";
    if (!includeInternal) continue;
    let arr = row.loc.dealAmount || 0;
    if (row.group) {
      arr = shownGroups.has(row.group.id) ? 0 : totalArr(locations.filter((l) => row.group.memberNames.includes(l.name)));
      shownGroups.add(row.group.id);
    }
    row.arr = arr ? `${formatArr(arr)} ARR` : "";
    row.sales = teamById[row.loc.salesPersonId]?.name || row.loc.salesRep || "";
  }

  // label column: just wide enough for the longest name/place + ARR column
  let labelW = 0;
  for (const r of locRows) {
    const left = Math.max(textW(F.name, r.loc.name || ""), textW(F.place, r.loc.place || ""), r.group ? textW(F.group, r.group.name) : 0);
    const right = Math.max(r.arr ? textW(F.arr, r.arr) : 0, r.sales ? Math.min(textW(F.sales, r.sales), 120) : 0);
    labelW = Math.max(labelW, left + (right ? right + 18 : 0));
  }
  const LABEL_W = Math.round(Math.min(Math.max(labelW + 36, 240), 380));

  // ── width-dependent layout (events/time-off lanes depend on label pixels)
  const layout = (W) => {
    const ppd = (W - LABEL_W) / totalDays;
    const xOf = (d) => LABEL_W + diffDays(rangeStart, d) * ppd;
    const clampX = (x) => Math.min(Math.max(x, LABEL_W), W);
    const place = (it, f, minW) => {
      const bx0 = clampX(xOf(it.s)), bx1 = clampX(xOf(it.eEx));
      const bw = Math.max(bx1 - bx0 - 2, minW);
      const lw = textW(f, it.label);
      const inside = lw + 18 <= bw;
      return { ...it, bx0, bw, inside, x0: bx0, x1: inside ? bx0 + bw : bx0 + bw + 6 + lw + 10 };
    };
    const events = eventSrc.map((e) => place(e, F.event, 7));
    const eventLanes = events.length ? packLanes(events, (i) => [i.x0, i.x1]) : 0;
    const ooo = oooSrc.map((t) => place(t, F.ooo, 7));
    const oooLanes = ooo.length ? packLanes(ooo, (i) => [i.x0, i.x1]) : 0;
    const rows = locRows.map((r) => {
      const items = r.items.map((p) => ({ ...place(p, F.phase, 8), lane: p.lane }));
      // a short phase whose name can't fit before the next bar moves to the
      // first lane where bar + name fit (adding a lane only if none does), so
      // crowded rows stay readable without stacking every row
      labelRoom(items);
      const span = (it) => [it.bx0, it.inside ? it.bx0 + it.bw : it.x1];
      const clash = (it, lane) => items.some((o) => o !== it && o.lane === lane && span(o)[0] < span(it)[1] && span(it)[0] < span(o)[1]);
      [...items].sort((a, b) => a.bx0 - b.bx0).forEach((it) => {
        if (it.inside) return;
        const room = Math.min(it.nextX - 6, W - 4) - (it.bx0 + it.bw + 5);
        if (room >= textW(F.phase, it.label)) return;
        let lane = 0;
        while (clash(it, lane)) lane++;
        it.lane = lane;
        labelRoom(items);
      });
      const lanes = Math.max(...items.map((i) => i.lane)) + 1;
      return { ...r, items, lanes, h: Math.max(LOC_MIN_H, rowH(lanes, LOC_LANE_H, LOC_BAR_H, LOC_PAD)) };
    });
    const eventRowH = eventLanes ? rowH(eventLanes, LANE_H, BAR_H, ROW_PAD) : 0;
    const oooRowH = oooLanes ? rowH(oooLanes, LANE_H, BAR_H, ROW_PAD) : 0;
    const emptyH = rows.length ? 0 : 70;
    const H = HEADER_H + eventRowH + oooRowH + rows.reduce((s, r) => s + r.h, 0) + emptyH;
    return { W, ppd, xOf, events, eventLanes, eventRowH, ooo, oooLanes, oooRowH, rows, emptyH, H };
  };
  // width follows height (stacking depends on width, so settle it twice)
  let L = layout(1920);
  for (let i = 0; i < 2; i++) L = layout(Math.round(Math.min(Math.max(L.H * ASPECT, MIN_W), MAX_W)));
  const W = L.W;
  // still short of the slide shape (few locations): give the location rows
  // the spare height, up to ~1.8x each, with their bars kept centered
  const spare = W / ASPECT - L.H;
  if (spare > 0 && L.rows.length) {
    const per = spare / L.rows.length;
    L.rows.forEach((r) => { const add = Math.min(per, r.h * 0.8); r.offset = add / 2; r.h += add; L.H += add; });
  }
  const H = Math.ceil(L.H);
  const SCALE = Math.min(Math.max(OUT_W / W, 2), 4);

  const canvas = document.createElement("canvas");
  canvas.width = Math.round(W * SCALE);
  canvas.height = Math.round(H * SCALE);
  const ctx = canvas.getContext("2d");
  ctx.scale(SCALE, SCALE);
  ctx.textBaseline = "middle";
  ctx.fillStyle = C.white;
  ctx.fillRect(0, 0, W, H);

  const { ppd, xOf } = L;
  const TL_W = W - LABEL_W;

  // ── background: weekend bands
  buildWeekendBands(rangeStart, addDays(rangeEnd, -1)).forEach((b) => {
    ctx.fillStyle = C.band;
    ctx.fillRect(LABEL_W + b.dayOffset * ppd, HEADER_H, b.widthDays * ppd, H - HEADER_H);
  });

  // ── header: quarters + months, month grid lines
  let m = new Date(rangeStart);
  while (m < rangeEnd) {
    const next = addMonths(m, 1);
    const x0 = xOf(m), x1 = xOf(next);
    if (m.getMonth() % 3 === 0 || m.getTime() === rangeStart.getTime()) {
      ctx.fillStyle = C.slate300;
      ctx.font = F.quarter;
      ctx.fillText(`Q${Math.floor(m.getMonth() / 3) + 1} ${m.getFullYear()}`, x0 + 10, QUARTER_H / 2 + 1);
      if (m.getMonth() % 3 === 0 && x0 > LABEL_W) { ctx.fillStyle = C.c200; ctx.fillRect(x0, 0, 1, QUARTER_H); }
    }
    ctx.fillStyle = C.slate500;
    ctx.font = F.month;
    const yr = m.getMonth() === 0 || m.getTime() === rangeStart.getTime() ? ` '${String(m.getFullYear()).slice(2)}` : "";
    ctx.fillText(ellipsize(ctx, `${MONTHS[m.getMonth()]}${yr}`, x1 - x0 - 14), x0 + 10, QUARTER_H + MONTH_H / 2);
    if (x0 > LABEL_W) { ctx.fillStyle = C.c300; ctx.fillRect(x0, QUARTER_H, 1, H - QUARTER_H); }
    m = next;
  }
  ctx.fillStyle = C.c200;
  ctx.fillRect(LABEL_W, QUARTER_H, TL_W, 1);
  ctx.fillRect(0, HEADER_H - 1, W, 1);

  // label column + "Updated" stamp in its empty header cell
  ctx.fillStyle = C.white;
  ctx.fillRect(0, 0, LABEL_W, H);
  ctx.fillStyle = C.c200;
  ctx.fillRect(0, HEADER_H - 1, LABEL_W, 1);
  ctx.font = F.updated; ctx.fillStyle = C.slate300;
  ctx.fillText(`UPDATED ${formatShort(todayStart()).toUpperCase()}, ${new Date().getFullYear()}`, 18, HEADER_H / 2);

  // ── rows
  let y = HEADER_H;
  const sectionLabel = (text, h) => {
    ctx.fillStyle = C.c100;
    ctx.fillRect(0, y, LABEL_W, h);
    ctx.fillStyle = "rgba(240,239,238,0.4)";
    ctx.fillRect(LABEL_W, y, TL_W, h);
    ctx.fillStyle = C.slate400; ctx.font = F.section;
    ctx.fillText(text.toUpperCase(), 18, y + h / 2);
  };
  const rowLine = (thick = 1, color = C.c200) => { ctx.fillStyle = color; ctx.fillRect(0, y - thick, W, thick); };

  // bar + label (inside if it fits, else beside, trimmed to the room before
  // the next bar in its lane)
  const drawBar = (it, top, barH, f, fill, insideColor, outsideColor, r = 6) => {
    fill(it, top, barH, r);
    ctx.font = f;
    if (it.inside) {
      ctx.fillStyle = insideColor;
      ctx.fillText(ellipsize(ctx, it.label, it.bw - 16), it.bx0 + 8, top + barH / 2 + 1);
    } else {
      const lx = it.bx0 + it.bw + 5;
      const room = Math.min((it.nextX ?? Infinity) - 6, W - 4) - lx;
      const t = ellipsize(ctx, it.label, room);
      if (t) { ctx.fillStyle = outsideColor; ctx.fillText(t, lx, top + barH / 2 + 1); }
    }
  };
  const solid = (color) => (it, top, h, r) => { roundRect(ctx, it.bx0, top, it.bw, h, r); ctx.fillStyle = color; ctx.fill(); };

  if (L.eventLanes) {
    sectionLabel("Holidays & events", L.eventRowH);
    L.events.forEach((it) => drawBar(it, y + ROW_PAD + it.lane * LANE_H, BAR_H, F.event, solid(C.ink), C.mint, C.ink));
    y += L.eventRowH; rowLine();
  }

  if (L.oooLanes) {
    sectionLabel("Out of office", L.oooRowH);
    L.ooo.forEach((it) => drawBar(it, y + ROW_PAD + it.lane * LANE_H, BAR_H, F.ooo, solid(it.color?.bg || C.slate400), it.color?.text || C.white, C.slate500));
    y += L.oooRowH;
  }
  if (L.eventLanes || L.oooLanes) rowLine(2, C.c300);

  for (const row of L.rows) {
    const { loc, items, h } = row;
    // right column: ARR + sales person
    const rx = LABEL_W - 16;
    ctx.textAlign = "right";
    if (row.arr) { ctx.font = F.arr; ctx.fillStyle = C.ink; ctx.fillText(row.arr, rx, y + (row.sales ? h / 2 - 9 : h / 2)); }
    if (row.sales) { ctx.font = F.sales; ctx.fillStyle = C.slate400; ctx.fillText(ellipsize(ctx, row.sales, 120), rx, y + (row.arr ? h / 2 + 9 : h / 2)); }
    ctx.textAlign = "left";
    const rightW = Math.max(row.arr ? textW(F.arr, row.arr) : 0, row.sales ? Math.min(textW(F.sales, row.sales), 120) : 0);
    const maxLW = LABEL_W - 34 - (rightW ? rightW + 14 : 0);

    // left column: group, name, place
    const lines = (row.group ? 1 : 0) + 1 + (loc.place ? 1 : 0);
    let ly = y + h / 2 - ((lines - 1) * 16) / 2;
    if (row.group) { ctx.font = F.group; ctx.fillStyle = C.beacon700; ctx.fillText(ellipsize(ctx, row.group.name, maxLW), 18, ly); ly += 16; }
    ctx.font = F.name; ctx.fillStyle = C.ink;
    ctx.fillText(ellipsize(ctx, loc.name || "Untitled", maxLW), 18, ly); ly += 16;
    if (loc.place) { ctx.font = F.place; ctx.fillStyle = C.slate400; ctx.fillText(ellipsize(ctx, loc.place, maxLW), 18, ly); }

    // phases: solid = confirmed, tinted + dashed = proposed, dashed gray = unassigned
    items.forEach((it) => {
      const top = y + (row.offset || 0) + LOC_PAD + it.lane * LOC_LANE_H;
      const owner = teamById[it.ownerId]?.color || null;
      const fill = (p, t, hh, r) => {
        roundRect(ctx, p.bx0, t, p.bw, hh, r);
        if (!owner) {
          ctx.fillStyle = C.white; ctx.fill();
          ctx.setLineDash([5, 3]); ctx.strokeStyle = C.slate300; ctx.lineWidth = 1.5; ctx.stroke(); ctx.setLineDash([]);
        } else if (p.confirmed) {
          ctx.fillStyle = owner.bg; ctx.fill();
        } else {
          ctx.fillStyle = hexToRgba(owner.bg, 0.22); ctx.fill();
          ctx.setLineDash([5, 3]); ctx.strokeStyle = owner.bg; ctx.lineWidth = 1.5; ctx.stroke(); ctx.setLineDash([]);
        }
      };
      const insideColor = !owner ? C.slate500 : it.confirmed ? owner.text : C.ink;
      drawBar(it, top, LOC_BAR_H, F.phase, fill, insideColor, C.ink, 7);
    });

    y += h; rowLine();
  }

  if (!L.rows.length) {
    ctx.font = font(500, 15); ctx.fillStyle = C.slate400;
    ctx.fillText("No locations scheduled in this range.", 18, y + L.emptyH / 2);
  }

  // label column divider
  ctx.fillStyle = C.c200;
  ctx.fillRect(LABEL_W - 1, 0, 1, H);

  // today marker
  const today = todayStart();
  if (today >= rangeStart && today < rangeEnd) {
    const tx = xOf(today) + ppd / 2;
    ctx.fillStyle = C.beacon;
    ctx.fillRect(tx - 1, QUARTER_H, 2, H - QUARTER_H);
    ctx.beginPath(); ctx.arc(tx, QUARTER_H + 2, 4.5, 0, Math.PI * 2); ctx.fill();
  }

  return new Promise((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error("Could not render image"))), "image/png"));
}
