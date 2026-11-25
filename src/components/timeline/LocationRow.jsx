import { useState } from "react";
import { Reorder, useDragControls } from "framer-motion";
import { CalendarCheck, Copy, ExternalLink, GripVertical, Layers, MapPin, RotateCcw, Split, Trash2 } from "lucide-react";
import { Checkbox } from "../fields";
import { canonPhaseLabel, diffDays, parseDate, rangesOverlap } from "../../lib/dateUtils";
import { formatArr } from "../../lib/dealAmount";
import { hubspotDealUrl } from "../../lib/hubspot";
import PhaseBar from "./PhaseBar";

export const ROW_HEIGHT = 68;
const PHASE_LANE_HEIGHT = 52;

const NO_CONFLICTS = new Set();
const NO_SELECTION = new Set();

// Overlapping phases (a real scheduling conflict, or several garages'
// installs at once) stack into separate lanes instead of rendering on top
// of each other. Lanes are kept STABLE across edits: each phase stays in the
// lane it was in last render as long as it still fits there, and only
// phases that no longer fit (or are new) get the first free lane. Without
// this, every drag re-sorted and re-packed all lanes from scratch, so the
// block you'd just moved — and others — jumped rows under the cursor.
// Back-to-back phases (one ending the day the next starts) don't overlap.
function assignPhaseLanes(entries, prevLaneById) {
  const lanes = [];
  const laneOf = new Map();
  const fits = (lane, e) => (lanes[lane] || []).every((o) => o.endDay <= e.startDay || e.endDay <= o.startDay);
  const put = (lane, e) => {
    (lanes[lane] ||= []).push(e);
    laneOf.set(e.id, lane);
  };
  const overlaps = (a, b) => a.startDay < b.endDay && b.startDay < a.endDay;
  const rest = [];
  for (const e of entries) {
    const prev = prevLaneById?.get(e.id);
    // Only phases that still overlap something keep a stacked lane; one that
    // overlaps nothing goes back to the main row so the row can shrink.
    const needsStacking = entries.some((o) => o !== e && overlaps(o, e));
    if (prev != null && needsStacking && fits(prev, e)) put(prev, e);
    else rest.push(e);
  }
  for (const e of rest) {
    let lane = 0;
    while (!fits(lane, e)) lane++;
    put(lane, e);
  }
  // Drop lanes left empty (e.g. after an overlap is resolved), keeping order.
  const remap = new Map();
  lanes.forEach((l, i) => l?.length && remap.set(i, remap.size));
  const laneById = new Map([...laneOf].map(([id, lane]) => [id, remap.get(lane)]));
  return { laneById, laneCount: Math.max(remap.size, 1) };
}

export default function LocationRow({
  location,
  group,
  groupPlace,
  arr = 0,
  onEditGroup,
  team,
  pxPerDay,
  rangeStart,
  onUpdatePhase,
  onDeletePhase,
  onArchive,
  onDeleteLocation,
  onEditLocation,
  onSplitLocation,
  onDuplicateLocation,
  onConfirmAllDates,
  onShiftPhases,
  onDuplicatePhase,
  allLocations,
  labelWidth,
  restoreMode = false,
  // Customer view: nothing editable and nothing internal (sales rep, owner
  // initials, conflict warnings, row actions) — just names, places and dates.
  readOnly = false,
  draggable = true,
  doubleBookedPhaseIds = NO_CONFLICTS,
  selectedPhaseIds = NO_SELECTION,
  onToggleSelect,
  dragGroup,
  onDragGroupChange,
  openPhaseId,
  onOpenPhase,
}) {
  const allDone = location.phases.length > 0 && location.phases.every((p) => p.done);
  const teamById = Object.fromEntries(team.map((t) => [t.id, t]));
  const controls = useDragControls();
  // A shared layer all phase labels portal into, so a later/overlapping
  // bar's opaque pill can never paint over an earlier phase's label text —
  // see PhaseBar's externalLabel portal.
  const [labelLayer, setLabelLayer] = useState(null);
  const otherLocations = (allLocations || []).filter((l) => l.id !== location.id);

  // Alternates each phase's narrow-bar label above/below the shared
  // midline, by chronological order rather than array order (seed data
  // doesn't always list phases in date order) — so two short, adjacent
  // phases (e.g. Install + Go Live) never render their labels on the same
  // line and overlap into unreadable text.
  const staggerByPhaseId = new Map(
    [...location.phases].sort((a, b) => a.start.localeCompare(b.start)).map((p, i) => [p.id, i % 2])
  );

  // Recompute lanes when the phases change, seeded with the previous
  // assignment so blocks keep their rows (React's "adjust state when props
  // change" pattern — no effect, no extra paint).
  const computeLanes = (prev) =>
    assignPhaseLanes(
      location.phases
        .map((p) => ({
          id: p.id,
          startDay: diffDays(rangeStart, parseDate(p.start)),
          endDay: diffDays(rangeStart, parseDate(p.end)),
        }))
        .sort((a, b) => a.startDay - b.startDay || a.endDay - b.endDay || a.id.localeCompare(b.id)),
      prev
    );
  const [lanesFor, setLanesFor] = useState({ phases: location.phases, rangeStart });
  const [lanes, setLanes] = useState(() => computeLanes(null));
  let current = lanes;
  if (lanesFor.phases !== location.phases || lanesFor.rangeStart !== rangeStart) {
    current = computeLanes(lanes.laneById);
    setLanesFor({ phases: location.phases, rangeStart });
    setLanes(current);
  }
  const { laneById, laneCount } = current;
  const rowHeight = laneCount > 1 ? laneCount * PHASE_LANE_HEIGHT : ROW_HEIGHT;

  return (
    <Reorder.Item
      value={location}
      dragListener={false}
      dragControls={controls}
      layoutId={`loc-${location.id}`}
      layout
      initial={{ opacity: 0, y: -8 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, scale: 0.97 }}
      transition={{ type: "spring", stiffness: 400, damping: 34 }}
      className="group/row flex border-b border-concrete-200"
      style={{ height: rowHeight }}
    >
      <div
        className={`sticky left-0 z-[45] flex shrink-0 flex-col justify-center gap-0.5 bg-white px-4 relative ${
          location.onHold ? "border-r-2 border-dashed border-caution-600" : "border-r border-concrete-200"
        }`}
        style={
          location.onHold
            ? {
                width: labelWidth,
                backgroundImage: "repeating-linear-gradient(135deg, rgba(217,158,50,0.05) 0 10px, rgba(217,158,50,0.12) 10px 20px)",
              }
            : { width: labelWidth }
        }
      >
        {group && (
          <span
            role={onEditGroup && !readOnly ? "button" : undefined}
            onClick={onEditGroup && !readOnly ? (e) => { e.stopPropagation(); onEditGroup(group); } : undefined}
            title={onEditGroup && !readOnly ? "Rename or add/remove garages" : undefined}
            className={`flex items-center gap-1 truncate text-[10px] font-bold text-beacon-700 ${
              onEditGroup && !readOnly ? "cursor-pointer hover:text-beacon-700/70" : ""
            }`}
          >
            <Layers size={10} className="shrink-0" />
            <span className="min-w-0 truncate">
              {group.name}
              {groupPlace && <span className="font-medium text-slate-400"> · {groupPlace}</span>}
            </span>
          </span>
        )}
        <div className="flex items-center gap-2">
          {draggable && !readOnly && (
            <span
              onPointerDown={(e) => controls.start(e)}
              className="shrink-0 cursor-grab touch-none text-slate-200 transition hover:text-slate-400"
            >
              <GripVertical size={16} />
            </span>
          )}
          {readOnly ? null : restoreMode ? (
            <button
              type="button"
              onClick={() => onArchive(location.id)}
              className="flex shrink-0 items-center gap-1 rounded-full border border-concrete-300 px-2 py-1 text-[11px] font-semibold text-slate-500 transition hover:border-vend-black hover:text-vend-black"
            >
              <RotateCcw size={11} /> Restore
            </button>
          ) : (
            <Checkbox checked={allDone} onChange={() => onArchive(location.id)} />
          )}
          {/* A div (not a button) so the name can be a real link to the
              HubSpot deal without nesting a link inside a button; clicking
              anywhere else in here still opens the edit dialog. The link is
              internal, so customer view shows a plain name. */}
          <div
            role={readOnly ? undefined : "button"}
            tabIndex={readOnly ? undefined : 0}
            onClick={readOnly ? undefined : () => onEditLocation?.(location)}
            onKeyDown={readOnly ? undefined : (e) => e.key === "Enter" && onEditLocation?.(location)}
            className={`-mx-2 min-w-0 flex-1 rounded-xl px-2 py-1 text-left transition duration-200 ${
              readOnly
                ? "cursor-default"
                : "cursor-pointer hover:bg-white hover:shadow-[0_2px_12px_rgba(15,23,42,0.08)] hover:ring-1 hover:ring-concrete-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-vend-black/20"
            }`}
          >
            {location.hubspotDealId && !readOnly ? (
              <a
                href={hubspotDealUrl(location.hubspotDealId)}
                target="_blank"
                rel="noreferrer"
                onClick={(e) => e.stopPropagation()}
                title="Open this deal in HubSpot"
                className="inline-flex max-w-full items-center gap-1 text-sm font-semibold text-vend-black hover:text-[#FF7A59]"
              >
                <span className="truncate hover:underline">{location.name}</span>
                <ExternalLink size={11} className="shrink-0 text-[#FF7A59]/70" />
              </a>
            ) : (
              <p className="truncate text-sm font-semibold text-vend-black">{location.name}</p>
            )}
            <div className="mt-0.5 flex flex-wrap items-center gap-1">
              <span className="inline-flex max-w-full items-center gap-1 truncate rounded-full bg-concrete-100 px-2 py-0.5 text-[10px] font-semibold text-slate-500">
                <MapPin size={10} className="shrink-0 text-slate-400" />
                {location.place || "Add city, state"}
              </span>
              {location.hasOnsiteStaff && (
                <span className="shrink-0 rounded-full bg-mint-200 px-2 py-0.5 text-[10px] font-bold text-mint-700">Spark</span>
              )}
              {location.onHold && (
                <span className="shrink-0 rounded-full bg-caution-100 px-2 py-0.5 text-[10px] font-bold text-caution-700">
                  On Hold
                </span>
              )}
            </div>
          </div>
        </div>
        {!!arr && !readOnly && (
          <span
            className="pointer-events-none absolute right-3 top-1.5 text-xs font-bold text-slate-500"
            title={group ? "Total ARR for this group" : "Deal ARR from HubSpot"}
          >
            {formatArr(arr)} ARR
          </span>
        )}
        {/* Vertically centered on the right edge, between the ARR (top) and the
            sales person (bottom), so hovering never hides either of them. */}
        {!readOnly && (
        <div className="pointer-events-none absolute right-2 top-1/2 z-10 flex shrink-0 -translate-y-1/2 items-center gap-0.5 opacity-0 transition group-hover/row:pointer-events-auto group-hover/row:opacity-100">
          {onConfirmAllDates && location.phases.length > 0 && (() => {
            // Filled when every phase is already confirmed; clicking then
            // puts them all back to proposed.
            const allConfirmed = location.phases.every((p) => p.confirmed);
            const label = allConfirmed ? "Set all dates back to proposed" : "Confirm all dates";
            return (
              <button
                type="button"
                onClick={() => onConfirmAllDates(location, !allConfirmed)}
                className={`shrink-0 rounded-full p-1.5 transition ${
                  allConfirmed
                    ? "text-mint-700 hover:bg-concrete-100 hover:text-vend-black"
                    : "text-slate-300 hover:bg-mint-200 hover:text-mint-700"
                }`}
                aria-label={label}
                aria-pressed={allConfirmed}
                title={label}
              >
                <CalendarCheck size={14} strokeWidth={allConfirmed ? 2.5 : 2} />
              </button>
            );
          })()}
          {onDuplicateLocation && (
            <button
              type="button"
              onClick={() => onDuplicateLocation(location)}
              className="shrink-0 rounded-full p-1.5 text-slate-300 transition hover:bg-concrete-100 hover:text-vend-black"
              aria-label="Duplicate garage"
              title="Duplicate garage"
            >
              <Copy size={14} />
            </button>
          )}
          {onSplitLocation && (
            <button
              type="button"
              onClick={() => onSplitLocation(location)}
              className="shrink-0 rounded-full p-1.5 text-slate-300 transition hover:bg-concrete-100 hover:text-vend-black"
              aria-label="Split into garages"
              title="Split into garages"
            >
              <Split size={14} />
            </button>
          )}
          <button
            type="button"
            onClick={() => onDeleteLocation(location.id)}
            className="shrink-0 rounded-full p-1.5 text-slate-300 transition hover:bg-alert-100 hover:text-alert-600"
            aria-label="Remove location"
          >
            <Trash2 size={14} />
          </button>
        </div>
        )}
        {!readOnly && teamById[location.salesPersonId] && (
          <span className="pointer-events-none absolute bottom-1 right-3 text-[10px] font-medium text-slate-400">
            {teamById[location.salesPersonId].name}
          </span>
        )}
      </div>
      <div className="relative flex-1">
        {location.phases.map((phase) => {
          const owner = teamById[phase.ownerId] ?? null;
          const inDragGroup = !!dragGroup && dragGroup.ids.has(phase.id);
          const isDragger = !!dragGroup && dragGroup.draggerId === phase.id;
          const externalOffsetPx = inDragGroup && !isDragger ? dragGroup.dx : 0;
          const selected = selectedPhaseIds.has(phase.id);
          // Onboarding is exempt from every conflict check — it's flexible/
          // remote work, so anything can overlap with it.
          const isOnboarding = canonPhaseLabel(phase.label) === "onboarding";
          const timeOffConflict =
            !isOnboarding && !!owner?.timeOff?.some((t) => rangesOverlap(phase.start, phase.end, t.start, t.end));
          const doubleBooked = !isOnboarding && doubleBookedPhaseIds.has(phase.id);
          const conflict = !readOnly && (timeOffConflict || doubleBooked);
          const conflictReasons = [
            timeOffConflict && `${owner?.name ?? "Owner"} is scheduled off during part of this range.`,
            doubleBooked && `${owner?.name ?? "Owner"} is double-booked on another install/go-live during part of this range.`,
          ].filter(Boolean);
          return (
            <PhaseBar
              key={phase.id}
              phase={phase}
              owner={owner?.color ?? null}
              ownerInitials={readOnly ? null : owner?.initials ?? null}
              readOnly={readOnly}
              team={team}
              pxPerDay={pxPerDay}
              rangeStart={rangeStart}
              conflict={conflict}
              conflictReasons={conflictReasons}
              externalOffsetPx={externalOffsetPx}
              selected={selected}
              selectedPhaseIds={selectedPhaseIds}
              onToggleSelect={() => onToggleSelect(phase.id)}
              open={openPhaseId === phase.id}
              onOpenChange={(next) => onOpenPhase?.(next ? phase.id : null)}
              labelStagger={staggerByPhaseId.get(phase.id)}
              laneTop={laneCount > 1 ? laneById.get(phase.id) * PHASE_LANE_HEIGHT + PHASE_LANE_HEIGHT / 2 : null}
              onChange={(patch) => onUpdatePhase(location.id, phase.id, patch)}
              onDelete={() => onDeletePhase(location.id, phase.id)}
              onMoving={(dx, groupIds) => onDragGroupChange({ draggerId: phase.id, ids: new Set(groupIds), dx })}
              onMoveEnd={() => onDragGroupChange(null)}
              onMove={(deltaDays, groupIds) => onShiftPhases(groupIds, deltaDays)}
              onDuplicate={onDuplicatePhase && ((targetId) => onDuplicatePhase(phase, targetId))}
              otherLocations={otherLocations}
              labelLayer={labelLayer}
            />
          );
        })}
        <div ref={setLabelLayer} className="pointer-events-none absolute inset-0" style={{ zIndex: 42 }} />
      </div>
    </Reorder.Item>
  );
}
