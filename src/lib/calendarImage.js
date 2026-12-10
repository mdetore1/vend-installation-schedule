// Renders the installation calendar to a PNG — a clean, slide-ready snapshot
// (company events/holidays, team time off, every location's phases) over a
// chosen month range. Drawn straight onto a canvas rather than screenshotting
// the live grid, so it's crisp, always light-themed and fits a 16:9 slide.
import { addDays, addMonths, buildWeekendBands, diffDays, formatShort, hexToRgba, parseDate, todayStart } from "./dateUtils";
import { formatArr, totalArr } from "./dealAmount";

const W = 1920;              // logical width (exported at 2x)
const SCALE = 2;
const LABEL_W = 400;
const TL_W = W - LABEL_W;
const TITLE_H = 76;
const QUARTER_H = 26;
const MONTH_H = 34;
const LANE_H = 30;
const BAR_H = 22;
const ROW_PAD = 10;
const LOC_LANE_H = 36;
const LOC_BAR_H = 28;
const LOC_MIN_H = 58;

const C = {
  ink: "#111114", slate300: "#99999e", slate400: "#737378", slate500: "#4a4a50",
  c100: "#f0efee", c200: "#e4e3e2", c300: "#d5d3d2", beacon: "#3e8bff", beacon700: "#2453a5",
  white: "#ffffff", band: "#f7f6f5",
};
const FONT = "Manrope, ui-sans-serif, system-ui, sans-serif";
const DISPLAY = "'Space Grotesk', Manrope, ui-sans-serif, sans-serif";
const font = (w, px, fam = FONT) => `${w} ${px}px ${fam}`;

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
  if (ctx.measureText(text).width <= maxW) return text;
  let t = text;
  while (t.length > 1 && ctx.measureText(t + "…").width > maxW) t = t.slice(0, -1);
  return t + "…";
}

// First-fit lanes by PIXEL extent (bar plus any label drawn beside it), so
// nothing on the exported image ever overlaps — unlike the live grid, there's
// no hover to untangle collisions on a slide.
function packLanes(items) {
  const laneEnds = [];
  for (const it of [...items].sort((a, b) => a.x0 - b.x0)) {
    // touching bars (one phase ending the day the next starts) share a lane
    let lane = laneEnds.findIndex((end) => end <= it.x0 + 0.5);
    if (lane === -1) { lane = laneEnds.length; laneEnds.push(0); }
    laneEnds[lane] = it.x1;
    it.lane = lane;
  }
  return Math.max(laneEnds.length, 1);
}

export async function renderCalendarImage({ locations = [], groups = [], team = [], companyEvents = [], startMonth, endMonth, includeTimeOff = true, includeInternal = true, title = "Installation Schedule" }) {
  try { await document.fonts?.ready; } catch { /* draw with fallbacks */ }

  const rangeStart = monthKeyToDate(startMonth);
  const rangeEnd = addMonths(monthKeyToDate(endMonth), 1);           // exclusive
  const totalDays = Math.max(diffDays(rangeStart, rangeEnd), 1);
  const ppd = TL_W / totalDays;
  const xOf = (date) => LABEL_W + diffDays(rangeStart, date) * ppd;
  const clampX = (x) => Math.min(Math.max(x, LABEL_W), W);

  const meas = document.createElement("canvas").getContext("2d");
  const textW = (f, t) => { meas.font = f; return meas.measureText(t).width; };

  // ── bar items for one row; `inclusive` = end date is the last day (events,
  // time off) vs. phases whose end is exclusive
  const barItems = (rows, { inclusive, labelFont, minW }) => rows
    .map((r) => {
      const s = parseDate(r.start), e = parseDate(r.end);
      if (!s || !e) return null;
      const eEx = inclusive ? addDays(e, 1) : e;
      if (eEx <= rangeStart || s >= rangeEnd) return null;
      const bx0 = clampX(xOf(s)), bx1 = clampX(xOf(eEx));
      const bw = Math.max(bx1 - bx0 - 2, minW);
      const lw = textW(labelFont, r.label);
      const inside = lw + 20 <= bw;
      const x1 = inside ? bx0 + bw : Math.min(bx0 + bw + 6 + lw + 8, W + 400);
      return { ...r, bx0, bw, inside, x0: bx0, x1 };
    })
    .filter(Boolean);

  // company events / holidays
  const eventFont = font(600, 13);
  const events = barItems(companyEvents.map((e) => ({ ...e, label: e.name || "Event" })), { inclusive: true, labelFont: eventFont, minW: 8 });
  const eventLanes = events.length ? packLanes(events) : 0;

  // team time off
  const oooFont = font(600, 12);
  const ooo = includeTimeOff
    ? barItems(team.flatMap((m) => (m.timeOff || []).map((t) => ({
        ...t, color: m.color, label: `${m.initials}: ${t.reason || "OOO"}`,
      }))), { inclusive: true, labelFont: oooFont, minW: 8 })
    : [];
  const oooLanes = ooo.length ? packLanes(ooo) : 0;

  // locations (only those with something inside the range)
  const teamById = Object.fromEntries(team.map((t) => [t.id, t]));
  const groupByName = new Map();
  groups.forEach((g) => g.memberNames?.forEach((n) => groupByName.set(n, g)));
  const phaseFont = font(600, 13);
  const locRows = locations
    .map((loc) => {
      const items = barItems((loc.phases || []).map((p) => ({ ...p, label: p.label || "Phase" })), { inclusive: false, labelFont: phaseFont, minW: 10 });
      if (!items.length) return null;
      const lanes = packLanes(items);
      return { loc, items, lanes, h: Math.max(LOC_MIN_H, lanes * LOC_LANE_H + ROW_PAD * 2 - (LOC_LANE_H - LOC_BAR_H)) };
    })
    .filter(Boolean);

  // ARR + sales person (right side of each label). A group's ARR shows once,
  // as the group total, on its topmost row in the image — same as the grid.
  if (includeInternal) {
    const shownGroups = new Set();
    for (const row of locRows) {
      const g = groupByName.get(row.loc.name);
      let arr = row.loc.dealAmount || 0;
      if (g) {
        arr = shownGroups.has(g.id) ? 0 : totalArr(locations.filter((l) => g.memberNames.includes(l.name)));
        shownGroups.add(g.id);
      }
      row.arr = arr ? `${formatArr(arr)} ARR` : "";
      row.sales = teamById[row.loc.salesPersonId]?.name || row.loc.salesRep || "";
    }
  }

  const eventRowH = eventLanes ? eventLanes * LANE_H + ROW_PAD * 2 - (LANE_H - BAR_H) : 0;
  const oooRowH = oooLanes ? oooLanes * LANE_H + ROW_PAD * 2 - (LANE_H - BAR_H) : 0;
  const bodyTop = TITLE_H + QUARTER_H + MONTH_H;
  const emptyH = locRows.length ? 0 : 80;
  const H = bodyTop + eventRowH + oooRowH + locRows.reduce((s, r) => s + r.h, 0) + emptyH + 1;

  const canvas = document.createElement("canvas");
  canvas.width = W * SCALE;
  canvas.height = Math.ceil(H * SCALE);
  const ctx = canvas.getContext("2d");
  ctx.scale(SCALE, SCALE);
  ctx.textBaseline = "middle";
  ctx.fillStyle = C.white;
  ctx.fillRect(0, 0, W, H);

  // ── title
  ctx.fillStyle = C.ink;
  ctx.font = font(700, 26, DISPLAY);
  ctx.fillText(title, 28, 32);
  const lastMonth = monthKeyToDate(endMonth);
  const sub = `${MONTHS[rangeStart.getMonth()]} ${rangeStart.getFullYear()} – ${MONTHS[lastMonth.getMonth()]} ${lastMonth.getFullYear()}  ·  Updated ${formatShort(todayStart())}, ${new Date().getFullYear()}`;
  ctx.fillStyle = C.slate400;
  ctx.font = font(500, 14);
  ctx.fillText(sub, 28, 58);

  // ── background: weekend bands, month lines (body only)
  const bodyBottom = H;
  buildWeekendBands(rangeStart, addDays(rangeEnd, -1)).forEach((b) => {
    ctx.fillStyle = C.band;
    ctx.fillRect(LABEL_W + b.dayOffset * ppd, bodyTop, b.widthDays * ppd, bodyBottom - bodyTop);
  });

  // ── header: quarters + months
  ctx.fillStyle = C.white;
  ctx.fillRect(LABEL_W, TITLE_H, TL_W, QUARTER_H + MONTH_H);
  let m = new Date(rangeStart);
  while (m < rangeEnd) {
    const next = addMonths(m, 1);
    const x0 = xOf(m), x1 = xOf(next);
    if (m.getMonth() % 3 === 0 || m.getTime() === rangeStart.getTime()) {
      ctx.fillStyle = C.slate300;
      ctx.font = font(700, 11);
      ctx.fillText(`Q${Math.floor(m.getMonth() / 3) + 1} ${m.getFullYear()}`, x0 + 12, TITLE_H + QUARTER_H / 2 + 1);
      if (m.getMonth() % 3 === 0 && x0 > LABEL_W) {
        ctx.fillStyle = C.c200;
        ctx.fillRect(x0, TITLE_H, 1, QUARTER_H);
      }
    }
    ctx.fillStyle = C.slate500;
    ctx.font = font(700, 14);
    const yr = m.getMonth() === 0 || m.getTime() === rangeStart.getTime() ? ` '${String(m.getFullYear()).slice(2)}` : "";
    ctx.fillText(ellipsize(ctx, `${MONTHS[m.getMonth()]}${yr}`, x1 - x0 - 16), x0 + 12, TITLE_H + QUARTER_H + MONTH_H / 2);
    if (x0 > LABEL_W) {
      ctx.fillStyle = C.c300;
      ctx.fillRect(x0, TITLE_H + QUARTER_H, 1, bodyBottom - TITLE_H - QUARTER_H);
    }
    m = next;
  }
  ctx.fillStyle = C.c200;
  ctx.fillRect(0, TITLE_H, W, 1);
  ctx.fillRect(0, bodyTop - 1, W, 1);

  // label column background
  ctx.fillStyle = C.white;
  ctx.fillRect(0, TITLE_H + 1, LABEL_W, bodyBottom - TITLE_H - 1);

  // ── rows
  let y = bodyTop;
  const sectionLabel = (text, h, shade) => {
    ctx.fillStyle = shade;
    ctx.fillRect(0, y, LABEL_W, h);
    ctx.fillStyle = C.slate400;
    ctx.font = font(700, 11);
    ctx.fillText(text.toUpperCase(), 20, y + h / 2);
  };
  const rowLine = () => { ctx.fillStyle = C.c200; ctx.fillRect(0, y - 1, W, 1); };

  const drawLabelBeside = (it, top, barH, f, color) => {
    ctx.font = f;
    ctx.fillStyle = color;
    ctx.fillText(it.label, it.bx0 + it.bw + 6, top + barH / 2 + 1);
  };

  if (eventLanes) {
    ctx.fillStyle = "rgba(240,239,238,0.35)";
    ctx.fillRect(LABEL_W, y, TL_W, eventRowH);
    sectionLabel("Company events / holidays", eventRowH, C.c100);
    events.forEach((it) => {
      const top = y + ROW_PAD + it.lane * LANE_H;
      roundRect(ctx, it.bx0, top, it.bw, BAR_H, 6);
      ctx.fillStyle = C.ink;
      ctx.fill();
      if (it.inside) {
        ctx.font = eventFont; ctx.fillStyle = "#00ffe0";
        ctx.fillText(ellipsize(ctx, it.label, it.bw - 16), it.bx0 + 8, top + BAR_H / 2 + 1);
      } else drawLabelBeside(it, top, BAR_H, eventFont, C.ink);
    });
    y += eventRowH; rowLine();
  }

  if (oooLanes) {
    ctx.fillStyle = "rgba(240,239,238,0.35)";
    ctx.fillRect(LABEL_W, y, TL_W, oooRowH);
    sectionLabel("Out of office", oooRowH, C.c100);
    ooo.forEach((it) => {
      const top = y + ROW_PAD + it.lane * LANE_H;
      roundRect(ctx, it.bx0, top, it.bw, BAR_H, 6);
      ctx.fillStyle = it.color?.bg || C.slate400;
      ctx.fill();
      if (it.inside) {
        ctx.font = oooFont; ctx.fillStyle = it.color?.text || C.white;
        ctx.fillText(ellipsize(ctx, it.label, it.bw - 16), it.bx0 + 8, top + BAR_H / 2 + 1);
      } else drawLabelBeside(it, top, BAR_H, oooFont, C.slate500);
    });
    y += oooRowH;
    ctx.fillStyle = C.c300; ctx.fillRect(0, y - 2, W, 2);
  }

  for (const row of locRows) {
    const { loc, items, h } = row;
    // label
    const g = groupByName.get(loc.name);
    const arrFont = font(700, 13), salesFont = font(500, 12);
    const rightW = Math.max(row.arr ? textW(arrFont, row.arr) : 0, row.sales ? Math.min(textW(salesFont, row.sales), 130) : 0);
    const rx = LABEL_W - 18;
    if (row.arr) {
      ctx.font = arrFont; ctx.fillStyle = C.ink; ctx.textAlign = "right";
      ctx.fillText(row.arr, rx, y + (row.sales ? h / 2 - 9 : h / 2));
    }
    if (row.sales) {
      ctx.font = salesFont; ctx.fillStyle = C.slate400; ctx.textAlign = "right";
      ctx.fillText(ellipsize(ctx, row.sales, 130), rx, y + (row.arr ? h / 2 + 10 : h / 2));
    }
    ctx.textAlign = "left";
    const lx = 20, maxLW = LABEL_W - 38 - (rightW ? rightW + 14 : 0);
    const hasPlace = !!loc.place;
    const lines = (g ? 1 : 0) + 1 + (hasPlace ? 1 : 0);
    let ly = y + h / 2 - ((lines - 1) * 17) / 2;
    if (g) {
      ctx.font = font(700, 11); ctx.fillStyle = C.beacon700;
      ctx.fillText(ellipsize(ctx, g.name, maxLW), lx, ly); ly += 17;
    }
    ctx.font = font(700, 15); ctx.fillStyle = C.ink;
    ctx.fillText(ellipsize(ctx, loc.name || "Untitled", maxLW), lx, ly); ly += 17;
    if (hasPlace) {
      ctx.font = font(500, 12); ctx.fillStyle = C.slate400;
      ctx.fillText(ellipsize(ctx, loc.place, maxLW), lx, ly);
    }

    // phases
    items.forEach((it) => {
      const top = y + ROW_PAD + it.lane * LOC_LANE_H;
      const owner = teamById[it.ownerId]?.color || null;
      roundRect(ctx, it.bx0, top, it.bw, LOC_BAR_H, 7);
      let textColor = C.ink;
      if (!owner) {
        ctx.fillStyle = C.white; ctx.fill();
        ctx.setLineDash([5, 3]); ctx.strokeStyle = C.slate300; ctx.lineWidth = 1.5; ctx.stroke(); ctx.setLineDash([]);
        textColor = C.slate500;
      } else if (it.confirmed) {
        ctx.fillStyle = owner.bg; ctx.fill();
        textColor = owner.text;
      } else {
        ctx.fillStyle = hexToRgba(owner.bg, 0.22); ctx.fill();
        ctx.setLineDash([5, 3]); ctx.strokeStyle = owner.bg; ctx.lineWidth = 1.5; ctx.stroke(); ctx.setLineDash([]);
      }
      if (it.inside) {
        ctx.font = phaseFont; ctx.fillStyle = textColor;
        ctx.fillText(ellipsize(ctx, it.label, it.bw - 18), it.bx0 + 10, top + LOC_BAR_H / 2 + 1);
      } else drawLabelBeside(it, top, LOC_BAR_H, phaseFont, C.ink);
    });

    y += h; rowLine();
  }

  if (!locRows.length) {
    ctx.font = font(500, 15); ctx.fillStyle = C.slate400;
    ctx.fillText("No locations scheduled in this range.", 20, y + emptyH / 2);
  }

  // label column divider
  ctx.fillStyle = C.c200;
  ctx.fillRect(LABEL_W - 1, TITLE_H, 1, H - TITLE_H);

  // today marker
  const today = todayStart();
  if (today >= rangeStart && today < rangeEnd) {
    const tx = xOf(today) + ppd / 2;
    ctx.fillStyle = C.beacon;
    ctx.fillRect(tx - 1, TITLE_H + QUARTER_H, 2, H - TITLE_H - QUARTER_H);
    ctx.beginPath(); ctx.arc(tx, TITLE_H + QUARTER_H + 2, 5, 0, Math.PI * 2); ctx.fill();
  }

  return new Promise((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error("Could not render image"))), "image/png"));
}
