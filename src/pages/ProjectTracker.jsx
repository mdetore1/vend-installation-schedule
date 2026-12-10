import { useEffect, useMemo, useRef, useState } from "react";
import { LayoutGroup } from "framer-motion";
import { Eye, Layers, Minus, Plus } from "lucide-react";
import { useLocalStorage, newId } from "../lib/storage";
import { useScheduleStore } from "../lib/scheduleStore";
import { useMapStore } from "../lib/mapStore";
import { useUndoToast } from "../lib/useUndoToast";
import UndoToast from "../components/UndoToast";
import ManageLocationGroupsModal from "../components/ManageLocationGroupsModal";
import {
  parseDate,
  addDays,
  startOfMonth,
  canonPhaseLabel,
  phasesOverlap,
  goLiveStart,
  latestScheduleDate,
  todayStart,
  diffDays,
  UNASSIGNED,
} from "../lib/dateUtils";
import TeamManagerButton from "../components/timeline/TeamManagerButton";
import LocationFilter from "../components/timeline/LocationFilter";
import LocationPicker from "../components/timeline/LocationPicker";
import TimelineGrid from "../components/timeline/TimelineGrid";
import CalendarDownloadButton from "../components/timeline/CalendarDownloadButton";
import CompletedStrip from "../components/timeline/CompletedStrip";
import QueueStrip from "../components/timeline/QueueStrip";
import AddLocationForm from "../components/timeline/AddLocationForm";
import SplitLocationModal from "../components/timeline/SplitLocationModal";

const MIN_PX = 3;
const MAX_PX = 20;
const LABEL_WIDTH_KEY = "vend.projectTracker.labelWidth";
const LABEL_WIDTH_MIN = 160;
const LABEL_WIDTH_MAX = 560;
const LABEL_FIXED_CHROME = 100; // grip + checkbox/restore + delete + paddings

// updatePhase/deletePhase/setArchived/deleteLocation/removeTeammate are
// deliberately left out here — they're wrapped below with undo support
// instead of going through the plain deny-for-viewers path.
const MUTATOR_NAMES = [
  "addTeammate",
  "updateTeammate",
  "reorderTeam",
  "addTimeOff",
  "updateTimeOff",
  "removeTimeOff",
  "addCompanyEvent",
  "updateCompanyEvent",
  "removeCompanyEvent",
  "addLocation",
  "shiftPhasesByIds",
  "duplicatePhase",
  "updateLocation",
  "addQueueItem",
  "addSalesRep",
  "updateQueueItem",
  "removeQueueItem",
  "promoteQueueItem",
];

let _measureCanvas;
function measureTextWidth(text, font) {
  if (!text) return 0;
  _measureCanvas ??= document.createElement("canvas");
  const ctx = _measureCanvas.getContext("2d");
  ctx.font = font;
  return ctx.measureText(text).width;
}

export default function ProjectTracker({ isAdmin = true }) {
  const store = useScheduleStore();
  const { data } = store;
  // Same map_groups records the Locations Map/Dashboard's "Group locations"
  // feature reads and writes — grouping Station Square here also groups it
  // there, and vice versa, one shared notion of "these garages belong
  // together" instead of a separate Schedule-only concept.
  const mapStore = useMapStore();
  const { groups, createGroup, updateGroup, deleteGroup } = mapStore;
  const [showGroups, setShowGroups] = useState(false);
  const [groupModalEditTarget, setGroupModalEditTarget] = useState(null);
  // Every write goes through the shared database now — a viewer's clicks
  // never reach Supabase at all, so there's nothing to bypass client-side.
  const denyWrite = () => window.alert("You have view-only access — ask an admin to make this change.");
  const mutators = useMemo(
    () => Object.fromEntries(MUTATOR_NAMES.map((n) => [n, isAdmin ? store[n] : denyWrite])),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [isAdmin, store.data]
  );
  const {
    addTeammate,
    updateTeammate,
    reorderTeam,
    addTimeOff,
    updateTimeOff,
    removeTimeOff,
    addCompanyEvent,
    updateCompanyEvent,
    removeCompanyEvent,
    addLocation,
    shiftPhasesByIds,
    duplicatePhase,
    updateLocation,
    addQueueItem,
    addSalesRep,
    updateQueueItem,
    promoteQueueItem,
  } = mutators;

  // A single-slot "undo my last action" — covers the handful of things
  // most likely to be an "oops" (dragged the wrong bar, deleted the wrong
  // phase/location, misclicked archive or remove-teammate, removed the
  // wrong queue item). Each wrapped mutator below snapshots the prior state
  // before writing, then a plain inverse write on undo restores it.
  // Auto-dismisses after a minute (see useUndoToast).
  const { undoAction, setUndoAction, runUndo, dismiss: dismissUndo } = useUndoToast();

  async function updatePhase(locId, phaseId, patch) {
    if (!isAdmin) return denyWrite();
    const prevPhase = data.locations.find((l) => l.id === locId)?.phases.find((p) => p.id === phaseId);
    await store.updatePhase(locId, phaseId, patch);
    if (prevPhase) {
      setUndoAction({ label: `Updated "${prevPhase.label}"`, run: () => store.updatePhase(locId, phaseId, prevPhase) });
    }
  }

  // Confirms (or un-confirms) every phase of one location in one click.
  // Undo puts each phase's own prior state back.
  async function confirmAllDates(location, confirmed) {
    if (!isAdmin) return denyWrite();
    const changed = location.phases.filter((p) => !!p.confirmed !== confirmed);
    if (!changed.length) return;
    await Promise.all(changed.map((p) => store.updatePhase(location.id, p.id, { confirmed })));
    setUndoAction({
      label: confirmed ? `Confirmed all dates for "${location.name}"` : `Set "${location.name}" dates back to proposed`,
      run: () => Promise.all(changed.map((p) => store.updatePhase(location.id, p.id, { confirmed: !!p.confirmed }))),
    });
  }

  async function deletePhase(locId, phaseId) {
    if (!isAdmin) return denyWrite();
    const prevPhase = data.locations.find((l) => l.id === locId)?.phases.find((p) => p.id === phaseId);
    await store.deletePhase(locId, phaseId);
    if (prevPhase) {
      setUndoAction({ label: `Deleted "${prevPhase.label}"`, run: () => store.restorePhase(locId, prevPhase) });
    }
  }

  async function deleteLocation(locId) {
    if (!isAdmin) return denyWrite();
    const prevLoc = data.locations.find((l) => l.id === locId);
    await store.deleteLocation(locId);
    if (prevLoc) {
      setUndoAction({ label: `Deleted "${prevLoc.name}"`, run: () => store.restoreLocation(prevLoc) });
    }
  }

  async function setArchived(locId, archived) {
    if (!isAdmin) return denyWrite();
    const prevLoc = data.locations.find((l) => l.id === locId);
    await store.setArchived(locId, archived);
    if (prevLoc) {
      setUndoAction({
        label: archived ? `Marked "${prevLoc.name}" complete` : `Restored "${prevLoc.name}"`,
        run: async () => {
          await store.setArchived(locId, prevLoc.archived);
          // Archiving force-marks every phase done — undo has to put each
          // phase's own prior done state back, not just flip the flag.
          if (archived) {
            await Promise.all(prevLoc.phases.map((p) => store.updatePhase(locId, p.id, { done: p.done })));
          }
        },
      });
    }
  }

  async function removeTeammate(id) {
    if (!isAdmin) return denyWrite();
    const prevMember = data.team.find((t) => t.id === id);
    await store.removeTeammate(id);
    if (prevMember) {
      setUndoAction({ label: `Removed "${prevMember.name}"`, run: () => store.restoreTeammate(prevMember) });
    }
  }

  async function removeQueueItemWithUndo(id) {
    if (!isAdmin) return denyWrite();
    const prevItem = (data.queue || []).find((q) => q.id === id);
    await store.removeQueueItem(id);
    if (prevItem) {
      setUndoAction({ label: `Removed "${prevItem.name}" from the queue`, run: () => store.restoreQueueItem(prevItem) });
    }
  }

  // One garage that actually covers several physical garages (e.g. "Four
  // Oaks Place" needs 3 separate rows/timelines) — renames the existing
  // location "<name> 1" and adds "<name> 2..N" as full copies of its
  // current timeline/settings, then groups all N under the original name
  // exactly like doing it by hand from "Group locations" would.
  // map_groups tracks membership by exact location NAME (not id), so
  // renaming a garage silently drops it out of its group unless whatever
  // group listed the old name gets updated to the new one too.
  async function syncGroupMembershipOnRename(oldName, newName) {
    if (!oldName || !newName || oldName === newName) return;
    const affected = groups.find((g) => g.memberNames.includes(oldName));
    if (!affected) return;
    await updateGroup(affected.id, {
      name: affected.name,
      memberNames: affected.memberNames.map((n) => (n === oldName ? newName : n)),
    });
  }

  const [splitTarget, setSplitTarget] = useState(null);
  async function splitLocation(location, count) {
    if (!isAdmin) return denyWrite();
    const baseName = location.name;
    const renamedName = `${baseName} 1`;
    await updateLocation(location.id, { name: renamedName });
    await syncGroupMembershipOnRename(baseName, renamedName);
    for (let i = 2; i <= count; i++) {
      await addLocation({
        // Every garage split off one deal stays linked to that deal.
        hubspotDealId: location.hubspotDealId,
        dealAmount: location.dealAmount,
        hubspotStage: location.hubspotStage,
        garageType: location.garageType,
        numberOfParkingSpaces: location.numberOfParkingSpaces,
        propertyType: location.propertyType,
        incumbentOperator: location.incumbentOperator,
        contractSignedDate: location.contractSignedDate,
        potentialGoLiveDate: location.potentialGoLiveDate,
        kiosks: location.kiosks,
        gates: location.gates,
        gatesKeepNew: location.gatesKeepNew,
        exitLanes: location.exitLanes,
        monthlyParkingBilling: location.monthlyParkingBilling,
        lpr: location.lpr,
        address: location.address,
        name: `${baseName} ${i}`,
        place: location.place,
        lanes: location.lanes,
        accessType: location.accessType,
        salesRep: location.salesRep,
        propertyManagement: location.propertyManagement,
        ownership: location.ownership,
        contractor: location.contractor,
        hasOnsiteStaff: location.hasOnsiteStaff,
        salesPersonId: location.salesPersonId,
        phases: location.phases.map((p) => ({ ...p, id: newId() })),
      });
    }
    const newNames = Array.from({ length: count - 1 }, (_, i) => `${baseName} ${i + 2}`);
    // If this garage was already part of a group (splitting one member of an
    // existing group further), fold the new garages into THAT group instead
    // of creating a second, overlapping one — two group rows sharing a
    // member breaks "Group locations" edit view (a location's name matching
    // another group's memberNames hides it from the checklist there).
    const existingGroup = groups.find((g) => g.memberNames.includes(renamedName));
    if (existingGroup) {
      await updateGroup(existingGroup.id, {
        name: existingGroup.name,
        memberNames: [...existingGroup.memberNames, ...newNames],
      });
    } else {
      await createGroup({ name: baseName, memberNames: [renamedName, ...newNames] });
    }
  }

  // A plain copy of one location — same timeline/settings, its own new row,
  // not renamed or grouped with the original (use "Group locations" after
  // if the two should show together).
  async function duplicateLocation(location) {
    if (!isAdmin) return denyWrite();
    const existingNames = new Set(data.locations.map((l) => l.name));
    let name = `${location.name} (copy)`;
    let n = 2;
    while (existingNames.has(name)) {
      name = `${location.name} (copy ${n})`;
      n++;
    }
    await addLocation({
      name,
      place: location.place,
      lanes: location.lanes,
      accessType: location.accessType,
      salesRep: location.salesRep,
      propertyManagement: location.propertyManagement,
      ownership: location.ownership,
      contractor: location.contractor,
      hasOnsiteStaff: location.hasOnsiteStaff,
      salesPersonId: location.salesPersonId,
      phases: location.phases.map((p) => ({ ...p, id: newId() })),
    });
  }

  const [pxPerDay, setPxPerDay] = useState(9);
  // One combined filter — { type: "owner"|"contractor"|"onsite", value } or
  // null — hides non-matching locations entirely rather than dimming their
  // phase bars, so a filtered view is a clean subset of the calendar.
  const [locationFilter, setLocationFilter] = useState(null);
  // Hand-picked locations/groups to show (empty = no restriction) — for
  // screen-sharing one customer's dates without their neighbors' on screen.
  // Deliberately not persisted: a reload goes back to the full calendar so
  // it can't be left narrowed to one customer by accident.
  const [selectedLocationIds, setSelectedLocationIds] = useState(() => new Set());
  // Hides everything internal (team time off, sales queue, owner names,
  // conflict warnings, edit controls) and makes the calendar read-only.
  const [customerView, setCustomerView] = useState(false);
  // The owner/contractor/onsite filters reveal internal staffing, so they
  // don't apply (and their control is hidden) while in customer view.
  const effectiveFilter = customerView ? null : locationFilter;
  const [showAdd, setShowAdd] = useState(false);
  const [addKey, setAddKey] = useState(0);
  const [stripOpen, setStripOpen] = useState(false);
  const [queueOpen, setQueueOpen] = useState(false);
  const [editingLocation, setEditingLocation] = useState(null);
  const [promoteItem, setPromoteItem] = useState(null);
  const [manualLabelWidth, setManualLabelWidth] = useLocalStorage(LABEL_WIDTH_KEY, null);

  // A location matches the combined filter if any of its phases (for the
  // owner filter) or its own fields (contractor, onsite staff) match —
  // non-matching locations are dropped from the array entirely below.
  const matchesLocationFilter = useMemo(() => {
    const teamIds = new Set(data.team.map((t) => t.id));
    return (l) => {
      if (selectedLocationIds.size && !selectedLocationIds.has(l.id)) return false;
      if (!effectiveFilter) return true;
      if (effectiveFilter.type === "contractor") return (l.contractor || "Task Force") === effectiveFilter.value;
      if (effectiveFilter.type === "onsite") return !!l.hasOnsiteStaff;
      if (effectiveFilter.type === "owner") {
        return l.phases.some((p) => (teamIds.has(p.ownerId) ? p.ownerId : UNASSIGNED) === effectiveFilter.value);
      }
      return true;
    };
  }, [data.team, effectiveFilter, selectedLocationIds]);

  // Always auto-sorted soonest-Go-Live-first — recomputed from each
  // location's phase dates on every render, so the calendar re-shuffles
  // itself automatically as dates change instead of relying on a persisted
  // manual order. On-hold locations sink to the bottom regardless of their
  // Go-Live date (still sorted by date among themselves) and rejoin the
  // normal order automatically as soon as Hold is turned off.
  //
  // Grouped garages (e.g. The Epic I and II) always stay together as one
  // block: the block sorts into the list by its best member (earliest Go
  // Live, not on hold), and the members sort among themselves — so another
  // client's location can never land in between them.
  const activeLocations = useMemo(() => {
    const visible = data.locations.filter((l) => !l.archived && matchesLocationFilter(l));
    const dateOf = (l) => goLiveStart(l.phases);
    const compareDates = (a, b) => {
      if (!a && !b) return 0;
      if (!a) return 1;
      if (!b) return -1;
      return a - b;
    };
    const compareLocations = (a, b) => {
      if (!!a.onHold !== !!b.onHold) return a.onHold ? 1 : -1;
      return compareDates(dateOf(a), dateOf(b));
    };

    const groupIdByLocationId = new Map();
    groups.forEach((g) => {
      visible.forEach((l) => {
        if (g.memberNames.includes(l.name)) groupIdByLocationId.set(l.id, g.id);
      });
    });
    const blocks = new Map();
    visible.forEach((l) => {
      const key = groupIdByLocationId.get(l.id) ?? `solo:${l.id}`;
      if (!blocks.has(key)) blocks.set(key, []);
      blocks.get(key).push(l);
    });

    return [...blocks.values()]
      .map((members) => {
        members.sort(compareLocations);
        return { members, lead: members[0] };
      })
      .sort((a, b) => compareLocations(a.lead, b.lead))
      .flatMap((block) => block.members);
  }, [data.locations, groups, matchesLocationFilter]);

  // The OOO row still just dims non-matching team members (it's a single
  // summary row, not a set of locations that can disappear), so it only
  // reacts to the owner half of the combined filter.
  const ownerFilterForOOO = effectiveFilter?.type === "owner" ? effectiveFilter.value : null;

  // Distinct contractors currently in use, for the filter dropdown —
  // derived from all active locations regardless of the filter itself, so
  // the option list doesn't shrink to just the currently-selected one.
  const contractors = useMemo(() => {
    const set = new Set(data.locations.filter((l) => !l.archived).map((l) => l.contractor || "Task Force"));
    return [...set].sort();
  }, [data.locations]);

  // Completed section orders itself most-recently-finished-first, same
  // auto-sort philosophy as the main calendar — and respects the same
  // combined filter as the active calendar (a completed location's real
  // owner/contractor/onsite-staff data is just as filterable as a live one).
  const archivedLocations = useMemo(() => {
    return data.locations
      .filter((l) => l.archived && matchesLocationFilter(l))
      .slice()
      .sort((a, b) => {
        const da = latestScheduleDate(a.phases);
        const db = latestScheduleDate(b.phases);
        if (!da && !db) return 0;
        if (!da) return 1;
        if (!db) return -1;
        return db - da;
      });
  }, [data.locations, matchesLocationFilter]);

  // Sales Queue items haven't been assigned an installer or a contractor
  // yet, so the owner/contractor filters can't meaningfully match one —
  // selecting either simply empties the queue view, same as if you asked
  // "show me only Sarah's locations" and nothing in the queue is Sarah's
  // yet. Onsite staff is already known pre-calendar, so that filter applies
  // directly.
  const filteredQueue = useMemo(() => {
    const queue = data.queue || [];
    if (!effectiveFilter) return queue;
    if (effectiveFilter.type === "onsite") return queue.filter((q) => !!q.hasOnsiteStaff);
    return [];
  }, [data.queue, effectiveFilter]);

  // Label column auto-fits to the longest current name/place so nothing
  // truncates; dragging the column's resize handle pins an explicit width
  // that persists and stops auto-fitting from overriding it.
  const autoLabelWidth = useMemo(() => {
    let widest = 0;
    data.locations.forEach((l) => {
      const nameW = measureTextWidth(l.name || "", "600 14px ui-sans-serif, system-ui, sans-serif");
      const placeW = l.place
        ? measureTextWidth(l.place, "600 10px ui-sans-serif, system-ui, sans-serif") + 30
        : 0;
      widest = Math.max(widest, nameW, placeW);
    });
    return Math.min(LABEL_WIDTH_MAX, Math.max(LABEL_WIDTH_MIN, Math.ceil(widest) + LABEL_FIXED_CHROME));
  }, [data.locations]);
  const labelWidth = manualLabelWidth ?? autoLabelWidth;

  const { rangeStart, rangeEnd } = useMemo(() => {
    const all = [
      ...activeLocations.flatMap((l) => l.phases),
      ...data.team.flatMap((t) => t.timeOff || []),
      ...(data.companyEvents || []),
    ];
    if (!all.length) {
      const start = startOfMonth(new Date());
      return { rangeStart: start, rangeEnd: addDays(start, 120) };
    }
    const starts = all.map((p) => parseDate(p.start).getTime());
    const ends = all.map((p) => parseDate(p.end).getTime());
    const min = new Date(Math.min(...starts));
    const max = new Date(Math.max(...ends));
    return {
      rangeStart: startOfMonth(addDays(min, -10)),
      rangeEnd: addDays(max, 21),
    };
  }, [activeLocations, data.team, data.companyEvents]);

  // Garages split off a deal before splits carried the link over ended up
  // with no deal at all. Splits name their garages "<group name> N" inside a
  // group of that same name, so a garage like that with no deal inherits it
  // from a groupmate that has one — only when all the groupmates that have
  // one agree, so a group of genuinely separate deals is never touched.
  const healedDeals = useRef(new Set());
  useEffect(() => {
    if (!isAdmin || !store.loaded || !groups.length) return;
    for (const g of groups) {
      const members = data.locations.filter((l) => !l.archived && g.memberNames.includes(l.name));
      const prefix = `${g.name} `;
      const numbered = members.filter((l) => l.name.startsWith(prefix) && /^\d+$/.test(l.name.slice(prefix.length)));
      const withDeal = numbered.filter((l) => l.hubspotDealId);
      const dealIds = new Set(withDeal.map((l) => l.hubspotDealId));
      if (dealIds.size !== 1) continue;
      const source = withDeal[0];
      for (const l of numbered) {
        if (l.hubspotDealId || healedDeals.current.has(l.id)) continue;
        healedDeals.current.add(l.id);
        store.setLocationDeal(l.id, { hubspotDealId: source.hubspotDealId, dealAmount: source.dealAmount });
      }
    }
  }, [isAdmin, store.loaded, groups, data.locations]); // eslint-disable-line react-hooks/exhaustive-deps

  // Opens scrolled to 3 weeks before today, rounded back to that week's
  // Monday — instead of the earliest date in the schedule, and instead of
  // just today itself — so there's a little recent-past context on-screen
  // alongside what's current. Runs once, the first time there's real data
  // to scroll against.
  const scrollRef = useRef(null);
  const scrolledToToday = useRef(false);
  useEffect(() => {
    if (scrolledToToday.current || !store.loaded || !scrollRef.current) return;
    scrolledToToday.current = true;
    const threeWeeksAgo = addDays(todayStart(), -21);
    const monday = addDays(threeWeeksAgo, -((threeWeeksAgo.getDay() + 6) % 7));
    const offsetDays = diffDays(rangeStart, monday);
    scrollRef.current.scrollLeft = Math.max(0, offsetDays * pxPerDay);
  }, [store.loaded, rangeStart, pxPerDay, labelWidth]);

  // Flags a phase when its owner is booked on another install/go-live at an
  // overlapping time — onboarding is excluded since one person can run
  // several of those in parallel, but installs/go-lives need them on-site.
  const doubleBookedPhaseIds = useMemo(() => {
    const byOwner = {};
    activeLocations.forEach((loc) => {
      loc.phases.forEach((p) => {
        const canon = canonPhaseLabel(p.label);
        if ((canon === "install" || canon === "golive") && p.ownerId && p.ownerId !== UNASSIGNED) {
          (byOwner[p.ownerId] ??= []).push(p);
        }
      });
    });
    const flagged = new Set();
    Object.values(byOwner).forEach((phases) => {
      for (let i = 0; i < phases.length; i++) {
        for (let j = i + 1; j < phases.length; j++) {
          if (phasesOverlap(phases[i].start, phases[i].end, phases[j].start, phases[j].end)) {
            flagged.add(phases[i].id);
            flagged.add(phases[j].id);
          }
        }
      }
    });
    return flagged;
  }, [activeLocations]);

  function openAddModal() {
    setAddKey((k) => k + 1);
    setShowAdd(true);
  }

  // "Add to calendar" opens the same name/place/phases modal used to create
  // a location from scratch, pre-filled with sensible defaults — rather than
  // silently guessing a schedule — so the deal's actual dates/owners get
  // confirmed before it lands on the calendar.
  function beginPromoteQueueItem(id) {
    const item = (data.queue || []).find((q) => q.id === id);
    if (item) setPromoteItem(item);
  }

  function finalizePromotion(fields) {
    if (promoteItem) promoteQueueItem(promoteItem, fields);
    setPromoteItem(null);
  }

  function openEditLocation(loc) {
    setEditingLocation(loc);
  }

  function finalizeEditLocation(patch) {
    if (!editingLocation) return;
    updateLocation(editingLocation.id, patch);
    if (patch.name) syncGroupMembershipOnRename(editingLocation.name, patch.name);
    setEditingLocation(null);
  }

  function handleArchive(id, archived) {
    setArchived(id, archived);
    if (archived) setStripOpen(true);
  }

  return (
    <div className="w-full p-6 sm:p-8">
      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-vend-black">Installation Schedule</h1>
          {!customerView && (
            <p className="mt-1 text-sm text-slate-400">
              Drag a phase to reschedule, drag its edge to resize, click it to edit. Shift+click phases to group them —
              drag any one of the group to move them all together.
            </p>
          )}
        </div>
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-1 rounded-full border border-concrete-300 bg-white p-1">
            <button
              type="button"
              onClick={() => setPxPerDay((v) => Math.max(MIN_PX, v - 2))}
              className="rounded-full p-1.5 text-slate-500 hover:bg-concrete-100"
              aria-label="Zoom out"
            >
              <Minus size={14} />
            </button>
            <button
              type="button"
              onClick={() => setPxPerDay((v) => Math.min(MAX_PX, v + 2))}
              className="rounded-full p-1.5 text-slate-500 hover:bg-concrete-100"
              aria-label="Zoom in"
            >
              <Plus size={14} />
            </button>
          </div>
          {isAdmin && !customerView && (
            <button
              type="button"
              onClick={openAddModal}
              className="inline-flex items-center gap-1.5 rounded-full bg-vend-black px-4 py-2 text-sm font-semibold text-white transition hover:opacity-90"
            >
              <Plus size={15} /> Add location
            </button>
          )}
        </div>
      </div>

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <LocationPicker
          // Customer view only offers what's actually on the schedule —
          // completed (launched) locations aren't part of what a customer sees.
          locations={customerView ? data.locations.filter((l) => !l.archived) : data.locations}
          groups={groups}
          selectedIds={selectedLocationIds}
          onChange={setSelectedLocationIds}
        />
        {!customerView && (
          <LocationFilter team={data.team} contractors={contractors} filter={locationFilter} onFilterChange={setLocationFilter} />
        )}
        <button
          type="button"
          onClick={() => setCustomerView((v) => !v)}
          title="Hide everything internal and make the calendar read-only, for sharing your screen with a customer"
          className={`inline-flex items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-xs font-semibold transition ${
            customerView
              ? "border-vend-black bg-vend-black text-white"
              : "border-concrete-300 text-slate-500 hover:border-vend-black hover:text-vend-black"
          }`}
        >
          <Eye size={13} /> Customer view
        </button>
        {!(customerView && selectedLocationIds.size === 0) && (
          <CalendarDownloadButton
            locations={activeLocations}
            groups={groups}
            team={data.team}
            companyEvents={data.companyEvents || []}
            includeTimeOff={!customerView}
            includeInternal={!customerView}
          />
        )}
        {isAdmin && !customerView && (
          <button
            type="button"
            onClick={() => setShowGroups(true)}
            className="inline-flex items-center gap-1.5 rounded-full border border-concrete-300 px-3.5 py-1.5 text-xs font-semibold text-slate-500 transition hover:border-vend-black hover:text-vend-black"
          >
            <Layers size={13} /> Group locations
          </button>
        )}
        {!customerView && (
          <TeamManagerButton
            team={data.team}
            onAddTeammate={addTeammate}
            onUpdateTeammate={updateTeammate}
            onRemoveTeammate={removeTeammate}
            onReorderTeam={reorderTeam}
            onAddTimeOff={addTimeOff}
            onRemoveTimeOff={removeTimeOff}
          />
        )}
      </div>

      {/* Nothing is shown until locations are picked — an empty selection
          would otherwise show every customer's locations, the exact thing
          customer view exists to prevent. */}
      {customerView && selectedLocationIds.size === 0 && (
        <div className="rounded-2xl border border-dashed border-concrete-300 bg-white px-6 py-16 text-center">
          <p className="font-display text-lg font-bold text-vend-black">Pick the locations to show</p>
          <p className="mt-1 text-sm text-slate-400">
            Customer view is on. Use the Locations menu above to choose this customer's locations or group — nothing
            else is shown until you do.
          </p>
        </div>
      )}
      <LayoutGroup>
        <div
          ref={scrollRef}
          className="scrollx overflow-auto rounded-2xl border border-concrete-200 bg-white"
          style={{ maxHeight: "calc(100vh - 300px)", ...(customerView && selectedLocationIds.size === 0 ? { display: "none" } : {}) }}
        >
          <TimelineGrid
            locations={activeLocations}
            groups={groups}
            team={data.team}
            pxPerDay={pxPerDay}
            rangeStart={rangeStart}
            rangeEnd={rangeEnd}
            ownerFilter={ownerFilterForOOO}
            onUpdatePhase={updatePhase}
            onDeletePhase={deletePhase}
            onArchive={(id) => handleArchive(id, true)}
            onDeleteLocation={deleteLocation}
            onEditLocation={openEditLocation}
            onSplitLocation={setSplitTarget}
            onDuplicateLocation={duplicateLocation}
            onConfirmAllDates={confirmAllDates}
            onEditGroup={(group) => {
              setGroupModalEditTarget(group);
              setShowGroups(true);
            }}
            onAddLocation={openAddModal}
            onShiftPhases={shiftPhasesByIds}
            onDuplicatePhase={duplicatePhase}
            onUpdateTimeOff={updateTimeOff}
            onRemoveTimeOff={removeTimeOff}
            companyEvents={data.companyEvents || []}
            onAddCompanyEvent={addCompanyEvent}
            onUpdateCompanyEvent={updateCompanyEvent}
            onRemoveCompanyEvent={removeCompanyEvent}
            doubleBookedPhaseIds={doubleBookedPhaseIds}
            sortable={false}
            readOnly={customerView}
            showOOO={!customerView}
            showBlankRows={!customerView}
            labelWidth={labelWidth}
            onResizeLabelWidth={setManualLabelWidth}
          />
        </div>

        {!customerView && (
        <QueueStrip
          queue={filteredQueue}
          salesReps={data.salesReps || []}
          onAddSalesRep={addSalesRep}
          open={queueOpen}
          onToggle={() => setQueueOpen((v) => !v)}
          onAdd={addQueueItem}
          onUpdate={updateQueueItem}
          onRemove={removeQueueItemWithUndo}
          onPromote={beginPromoteQueueItem}
        />
        )}

        {!customerView && (
        <CompletedStrip
          locations={archivedLocations}
          team={data.team}
          open={stripOpen}
          onToggle={() => setStripOpen((v) => !v)}
          onRestore={(id) => handleArchive(id, false)}
          pxPerDay={pxPerDay}
          onUpdatePhase={updatePhase}
          onDeletePhase={deletePhase}
          onDeleteLocation={deleteLocation}
          onEditLocation={openEditLocation}
          onShiftPhases={shiftPhasesByIds}
          labelWidth={labelWidth}
          onResizeLabelWidth={setManualLabelWidth}
        />
        )}
      </LayoutGroup>

      <AddLocationForm
        key={addKey}
        open={showAdd}
        onClose={() => setShowAdd(false)}
        team={data.team}
        onSubmit={(loc) => {
          addLocation(loc);
          setShowAdd(false);
        }}
      />

      <AddLocationForm
        key={promoteItem?.id || "promote-none"}
        open={!!promoteItem}
        onClose={() => setPromoteItem(null)}
        team={data.team}
        title="Add to calendar"
        submitLabel="Add to calendar"
        initialName={promoteItem?.name || ""}
        initialPlace={promoteItem?.place || ""}
        initialHasOnsiteStaff={promoteItem?.hasOnsiteStaff || false}
        initialSalesPersonId={
          data.team.find(
            (t) => t.department === "Sales" && t.name.toLowerCase() === (promoteItem?.salesRep || "").toLowerCase()
          )?.id || UNASSIGNED
        }
        onSubmit={finalizePromotion}
      />

      <AddLocationForm
        key={editingLocation?.id || "edit-none"}
        open={!!editingLocation}
        onClose={() => setEditingLocation(null)}
        team={data.team}
        title="Edit location"
        submitLabel="Save changes"
        initialName={editingLocation?.name || ""}
        initialPlace={editingLocation?.place || ""}
        initialContractor={editingLocation?.contractor || ""}
        initialHasOnsiteStaff={editingLocation?.hasOnsiteStaff || false}
        initialSalesPersonId={editingLocation?.salesPersonId || UNASSIGNED}
        initialPhases={editingLocation?.phases}
        infoLocation={editingLocation}
        canEdit={isAdmin}
        onSubmit={finalizeEditLocation}
      />

      <SplitLocationModal
        open={!!splitTarget}
        location={splitTarget}
        onClose={() => setSplitTarget(null)}
        onSubmit={(count) => splitLocation(splitTarget, count)}
      />

      <ManageLocationGroupsModal
        open={showGroups}
        onClose={() => {
          setShowGroups(false);
          setGroupModalEditTarget(null);
        }}
        groups={groups}
        locations={data.locations}
        onCreateGroup={createGroup}
        onUpdateGroup={updateGroup}
        onDeleteGroup={deleteGroup}
        initialEditGroup={groupModalEditTarget}
      />

      <UndoToast action={undoAction} onUndo={runUndo} onDismiss={dismissUndo} />
    </div>
  );
}
