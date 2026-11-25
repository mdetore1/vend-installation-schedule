// Shared-database version of the Installation Schedule's data layer.
// Replaces the old useLocalStorage(STORAGE_KEY, ...) — every mutator here
// writes to Supabase instead of a single per-browser blob, and a realtime
// subscription refetches whenever ANY connected client changes the data,
// so everyone's screen reflects the same shared schedule live.
import { useCallback, useEffect, useMemo, useState } from "react";
import { supabase } from "./supabaseClient";
import { nextColor, initialsOf, UNASSIGNED, earliestScheduleDate, canonPhaseLabel } from "./dateUtils";
import { DEFAULT_DEPARTMENT, normalizeAccessType } from "./locationDefaults";

// Onboarding-owned tasks (including "Onboarding/Implementation") default to
// whoever owns that location's Onboarding phase; Implementation-owned tasks
// default to whoever owns the Install phase — matches how those two roles
// map onto the Installation Schedule's actual phase owners. Anything else
// (Sales, Internal, External/Client, a named individual, etc.) has no smart
// default and starts Unassigned, same as before.
function defaultAssigneeForRole(role, phases) {
  const r = (role || "").toLowerCase();
  const ownerOf = (canon) => {
    const owner = phases.find((p) => canonPhaseLabel(p.label) === canon)?.ownerId;
    return owner && owner !== UNASSIGNED ? owner : null;
  };
  if (r.includes("onboarding")) return ownerOf("onboarding");
  if (r.includes("implementation")) return ownerOf("install");
  return null;
}

function phaseToRow(p) {
  return {
    label: p.label,
    owner_id: !p.ownerId || p.ownerId === UNASSIGNED ? null : p.ownerId,
    start_date: p.start,
    end_date: p.end,
    confirmed: !!p.confirmed,
    done: !!p.done,
    conflict_acknowledged: !!p.conflictAcknowledged,
  };
}

// Sales Pipeline's own stage order — the queue groups by where a deal
// actually is before sorting alphabetically within that group, so it reads
// as "here's what's in Negotiation, here's what's in Final Proposal," not
// one flat alphabetical list with stages interleaved. Manually-added items
// with no HubSpot stage sort after every known stage.
const QUEUE_STAGE_ORDER = ["Discovery", "Qualification", "Scoping", "Proof of Value", "Proposal", "Final Proposal", "Negotiation", "Closed Won"];
function queueStageRank(stage) {
  const i = QUEUE_STAGE_ORDER.indexOf(stage);
  return i === -1 ? QUEUE_STAGE_ORDER.length : i;
}

function locationToRow(l) {
  return {
    name: l.name,
    place: l.place || "",
    lanes: l.lanes ?? null,
    access_type: l.accessType ?? null,
    sales_rep: l.salesRep ?? null,
    property_management: l.propertyManagement ?? null,
    ownership: l.ownership ?? null,
    contractor: l.contractor || "Task Force",
    has_onsite_staff: !!l.hasOnsiteStaff,
    sales_person_id: l.salesPersonId && l.salesPersonId !== UNASSIGNED ? l.salesPersonId : null,
  };
}

// Plus the deal's street address (schema_location_address.sql).
const HARDWARE_COLUMNS = ["kiosks", "gates", "gates_keep_new", "exit_lanes", "monthly_parking_billing", "lpr", "address"];
// Row (snake_case) -> camelCase hardware fields, same on queue items and locations.
const hardwareFromRow = (r) => ({
  kiosks: r.kiosks ?? null,
  gates: r.gates ?? null,
  gatesKeepNew: r.gates_keep_new ?? null,
  exitLanes: r.exit_lanes ?? null,
  monthlyParkingBilling: r.monthly_parking_billing ?? null,
  lpr: r.lpr ?? null,
  address: r.address ?? null,
});

// HubSpot deal details kept on a location for reference after it leaves the
// Sales queue (schema_location_hubspot_info.sql). Same camelCase names on a
// queue item and a location, so either can be the source.
const HUBSPOT_INFO_COLUMNS = [
  "hubspot_stage",
  "garage_type",
  "number_of_parking_spaces",
  "property_type",
  "incumbent_operator",
  "contract_signed_date",
  "potential_go_live_date",
  // Hardware (schema_hubspot_hardware.sql). Entry lanes are the `lanes` column.
  ...HARDWARE_COLUMNS,
];
function hardwareToRow(src) {
  return {
    kiosks: src.kiosks ?? null,
    gates: src.gates ?? null,
    gates_keep_new: src.gatesKeepNew ?? null,
    exit_lanes: src.exitLanes ?? null,
    monthly_parking_billing: src.monthlyParkingBilling ?? null,
    lpr: src.lpr ?? null,
    address: src.address ?? null,
  };
}
function hubspotInfoToRow(src) {
  return {
    hubspot_stage: src.hubspotStage ?? null,
    garage_type: src.garageType ?? null,
    number_of_parking_spaces: src.numberOfParkingSpaces ?? null,
    property_type: src.propertyType ?? null,
    incumbent_operator: src.incumbentOperator ?? null,
    contract_signed_date: src.contractSignedDate || null,
    potential_go_live_date: src.potentialGoLiveDate || null,
    ...hardwareToRow(src),
  };
}

export function useScheduleStore() {
  const [teamRows, setTeamRows] = useState([]);
  const [timeOffRows, setTimeOffRows] = useState([]);
  const [locationRows, setLocationRows] = useState([]);
  const [phaseRows, setPhaseRows] = useState([]);
  const [queueRows, setQueueRows] = useState([]);
  const [salesRepRows, setSalesRepRows] = useState([]);
  const [companyEventRows, setCompanyEventRows] = useState([]);
  const [templateRows, setTemplateRows] = useState([]);
  const [progressRows, setProgressRows] = useState([]);
  const [loaded, setLoaded] = useState(false);

  const refetchAll = useCallback(async () => {
    const [team, timeOff, locations, phases, queue, salesReps, companyEvents, template, progress] = await Promise.all([
      supabase.from("team_members").select("*").order("sort_order"),
      supabase.from("time_off").select("*"),
      supabase.from("locations").select("*").order("sort_order"),
      supabase.from("phases").select("*"),
      supabase.from("queue_items").select("*").order("created_at"),
      supabase.from("sales_reps").select("*").order("name"),
      supabase.from("company_events").select("*").order("start_date"),
      supabase.from("checklist_items").select("*").order("sort_order"),
      supabase.from("checklist_progress").select("*"),
    ]);
    setTeamRows(team.data ?? []);
    setTimeOffRows(timeOff.data ?? []);
    setLocationRows(locations.data ?? []);
    setPhaseRows(phases.data ?? []);
    setQueueRows(queue.data ?? []);
    setSalesRepRows(salesReps.data ?? []);
    setCompanyEventRows(companyEvents.data ?? []);
    setTemplateRows(template.data ?? []);
    setProgressRows(progress.data ?? []);
    setLoaded(true);
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial fetch on mount; no framework-level loader in this app
    refetchAll();

    // Realtime fires once per changed ROW, and every event used to trigger
    // a full 9-table refetch — so a background sync touching ~150 rows made
    // every open tab run ~150 refetches at once and freeze. Bursts are now
    // coalesced: wait for a brief lull (or at most MAX_WAIT) and run ONE
    // refetch, never overlapping a fetch that's already in flight. A single
    // ordinary edit still refreshes within ~150ms.
    const DEBOUNCE_MS = 150;
    const MAX_WAIT_MS = 1000;
    let timer = null;
    let firstAt = 0;
    let inFlight = false;
    let dirty = false;
    async function run() {
      if (inFlight) {
        dirty = true;
        return;
      }
      inFlight = true;
      try {
        await refetchAll();
      } finally {
        inFlight = false;
        if (dirty) {
          dirty = false;
          run();
        }
      }
    }
    function schedule() {
      const now = Date.now();
      if (!timer) firstAt = now;
      clearTimeout(timer);
      const wait = Math.max(0, Math.min(DEBOUNCE_MS, firstAt + MAX_WAIT_MS - now));
      timer = setTimeout(() => {
        timer = null;
        run();
      }, wait);
    }

    const channel = supabase
      .channel("schedule-changes")
      .on("postgres_changes", { event: "*", schema: "public", table: "team_members" }, schedule)
      .on("postgres_changes", { event: "*", schema: "public", table: "time_off" }, schedule)
      .on("postgres_changes", { event: "*", schema: "public", table: "locations" }, schedule)
      .on("postgres_changes", { event: "*", schema: "public", table: "phases" }, schedule)
      .on("postgres_changes", { event: "*", schema: "public", table: "queue_items" }, schedule)
      .on("postgres_changes", { event: "*", schema: "public", table: "sales_reps" }, schedule)
      .on("postgres_changes", { event: "*", schema: "public", table: "company_events" }, schedule)
      .on("postgres_changes", { event: "*", schema: "public", table: "checklist_items" }, schedule)
      .on("postgres_changes", { event: "*", schema: "public", table: "checklist_progress" }, schedule)
      .subscribe();
    return () => {
      clearTimeout(timer);
      supabase.removeChannel(channel);
    };
  }, [refetchAll]);

  const data = useMemo(() => {
    const team = teamRows.map((t) => ({
      id: t.id,
      name: t.name,
      initials: t.initials,
      department: t.department || DEFAULT_DEPARTMENT,
      color: { bg: t.color_bg, text: t.color_text },
      timeOff: timeOffRows
        .filter((o) => o.team_member_id === t.id)
        .map((o) => ({ id: o.id, start: o.start_date, end: o.end_date, reason: o.reason || "" })),
    }));
    // location_id null = shared template item (every non-archived location
    // gets it, edited only from Manage Template); set = a one-off task added
    // from inside that single location's own checklist, invisible elsewhere.
    const checklistTemplate = templateRows
      .map((t) => ({
        id: t.id,
        stage: t.stage,
        category: t.category || "",
        task: t.task,
        timing: t.timing || "",
        notes: t.notes || "",
        referenceLinks: t.links || [],
        attachments: t.attachments || [],
        defaultOwnerRole: t.default_owner_role || "",
        sortOrder: t.sort_order,
        locationId: t.location_id || null,
      }))
      .sort((a, b) => a.sortOrder - b.sortOrder);
    const locations = locationRows.map((l) => {
      const locPhases = phaseRows
        .filter((p) => p.location_id === l.id)
        .map((p) => ({
          id: p.id,
          label: p.label,
          ownerId: p.owner_id || UNASSIGNED,
          start: p.start_date,
          end: p.end_date,
          confirmed: p.confirmed,
          done: p.done,
          conflictAcknowledged: p.conflict_acknowledged,
        }))
        // Postgres returns rows in no fixed order (an updated row tends to
        // move to the end), so pin one: by start date, then id.
        .sort((a, b) => (a.start || "").localeCompare(b.start || "") || a.id.localeCompare(b.id));
      return {
        id: l.id,
        name: l.name,
        place: l.place || "",
        archived: l.archived,
        lanes: l.lanes,
        accessType: normalizeAccessType(l.access_type),
        salesRep: l.sales_rep,
        propertyManagement: l.property_management,
        ownership: l.ownership,
        contractor: l.contractor || "Task Force",
        hasOnsiteStaff: !!l.has_onsite_staff,
        salesPersonId: l.sales_person_id || UNASSIGNED,
        // The HubSpot deal this location came from (set when it's promoted off
        // the Sales queue, or backfilled by the sync) — keeps the link alive
        // after the queue row is gone.
        hubspotDealId: l.hubspot_deal_id || null,
        // The deal's ARR, kept current by the HubSpot sync (by deal id).
        dealAmount: l.deal_amount != null ? Number(l.deal_amount) : null,
        // HubSpot deal details carried over from the Sales queue (and kept
        // current by the sync) — shown on the location's Info tab.
        hubspotStage: l.hubspot_stage || null,
        garageType: l.garage_type || null,
        numberOfParkingSpaces: l.number_of_parking_spaces ?? null,
        propertyType: l.property_type || null,
        incumbentOperator: l.incumbent_operator || null,
        contractSignedDate: l.contract_signed_date || null,
        potentialGoLiveDate: l.potential_go_live_date || null,
        ...hardwareFromRow(l),
        // Overrides the auto-computed "current stage" (lowest stage with an
        // incomplete item) — e.g. still waiting on one Pre-Onboarding task but
        // the team has already moved on to Onboarding work. Null means "just
        // use the automatic calculation."
        stageOverride: l.stage_override || null,
        onHold: !!l.on_hold,
        phases: locPhases,
        // Archived locations read from their frozen snapshot (taken the moment
        // they were archived) instead of the live template — this is what
        // guarantees a template edit made later never alters an
        // already-launched location's historical record. Locations archived
        // before this existed have no snapshot yet, so they fall back to the
        // live merge until the next time they're archived.
        checklist:
          l.archived && l.checklist_snapshot
            ? l.checklist_snapshot
            : checklistTemplate
                .filter((item) => !item.locationId || item.locationId === l.id)
                .map((item) => {
                  const p = progressRows.find((r) => r.location_id === l.id && r.checklist_item_id === item.id);
                  // checklist_progress.excluded hides a shared template task
                  // for just this one location, without touching it for
                  // anyone else — how the per-location Delete button removes
                  // a shared task (a location-only task is just deleted
                  // outright instead, since it never existed anywhere else).
                  if (p?.excluded) return null;
                  return {
                    itemId: item.id,
                    stage: item.stage,
                    category: item.category,
                    task: item.task,
                    timing: item.timing,
                    instructions: item.notes,
                    referenceLinks: item.referenceLinks,
                    attachments: item.attachments,
                    sortOrder: item.sortOrder,
                    locationId: item.locationId,
                    done: p?.done ?? false,
                    assigneeId: p?.assignee_id || defaultAssigneeForRole(item.defaultOwnerRole, locPhases) || UNASSIGNED,
                    locationNotes: p?.notes || "",
                    links: p?.links || [],
                  };
                })
                .filter(Boolean),
      };
    });
    // A queue item whose HubSpot deal is already on the calendar is a
    // leftover duplicate (the sync deletes these, but only once it runs) —
    // never show the same deal in both places.
    const dealsOnCalendar = new Set(locationRows.map((l) => l.hubspot_deal_id).filter(Boolean));
    const queue = queueRows
      .filter((q) => !q.hubspot_deal_id || !dealsOnCalendar.has(q.hubspot_deal_id))
      .map((q) => ({
      id: q.id,
      name: q.name,
      place: q.place || "",
      lanes: q.lanes,
      accessType: normalizeAccessType(q.access_type),
      contractState: q.contract_state,
      potentialGoLiveDate: q.potential_go_live_date,
      salesRep: q.sales_rep,
      propertyManagement: q.property_management,
      ownership: q.ownership,
      hasOnsiteStaff: !!q.has_onsite_staff,
      hubspotDealId: q.hubspot_deal_id,
      hubspotStage: q.hubspot_stage,
      garageType: q.garage_type,
      numberOfParkingSpaces: q.number_of_parking_spaces,
      propertyType: q.property_type,
      incumbentOperator: q.incumbent_operator,
      dealAmount: q.deal_amount,
      contractSignedDate: q.contract_signed_date,
      salesGroup: q.sales_group,
      ...hardwareFromRow(q),
    })).sort((a, b) => {
      const rankDiff = queueStageRank(a.hubspotStage) - queueStageRank(b.hubspotStage);
      return rankDiff !== 0 ? rankDiff : a.name.localeCompare(b.name);
    });
    const salesReps = salesRepRows.map((r) => r.name);
    const companyEvents = companyEventRows.map((e) => ({ id: e.id, name: e.name, start: e.start_date, end: e.end_date }));
    return { team, locations, queue, salesReps, companyEvents, checklistTemplate };
  }, [teamRows, timeOffRows, locationRows, phaseRows, queueRows, salesRepRows, companyEventRows, templateRows, progressRows]);

  // Reconciles a submitted phases array (from a bulk edit modal — a mix of
  // existing DB rows and freshly-typed new ones) against what's actually in
  // the database for that location: update matches, insert new ones, delete
  // anything no longer present.
  async function syncLocationPhases(locationId, submittedPhases) {
    const existingIds = new Set(phaseRows.filter((p) => p.location_id === locationId).map((p) => p.id));
    const toDelete = [...existingIds].filter((id) => !submittedPhases.some((p) => p.id === id));
    const toUpdate = submittedPhases.filter((p) => existingIds.has(p.id));
    const toInsert = submittedPhases.filter((p) => !existingIds.has(p.id));
    await Promise.all([
      toDelete.length ? supabase.from("phases").delete().in("id", toDelete) : null,
      ...toUpdate.map((p) => supabase.from("phases").update(phaseToRow(p)).eq("id", p.id)),
      toInsert.length
        ? supabase.from("phases").insert(toInsert.map((p) => ({ ...phaseToRow(p), location_id: locationId })))
        : null,
    ]);
  }

  // ---- team ----
  async function addTeammate(name, department = DEFAULT_DEPARTMENT) {
    const color = nextColor(teamRows);
    const nextOrder = teamRows.reduce((max, t) => Math.max(max, t.sort_order ?? 0), -1) + 1;
    await supabase.from("team_members").insert({
      name,
      initials: initialsOf(name),
      department,
      color_bg: color.bg,
      color_text: color.text,
      sort_order: nextOrder,
    });
  }
  async function updateTeammate(id, patch) {
    const row = {};
    if (patch.name !== undefined) row.name = patch.name;
    if (patch.initials !== undefined) row.initials = patch.initials;
    if (patch.department !== undefined) row.department = patch.department;
    if (patch.color !== undefined) {
      row.color_bg = patch.color.bg;
      row.color_text = patch.color.text;
    }
    await supabase.from("team_members").update(row).eq("id", id);
  }
  async function removeTeammate(id) {
    await supabase.from("team_members").delete().eq("id", id);
  }
  // Re-inserts a removed teammate with their original id, so an undo lands
  // back in the same identity (any historical phases still owned by them
  // stay correctly linked) rather than becoming a new person.
  async function restoreTeammate(member) {
    await supabase.from("team_members").insert({
      id: member.id,
      name: member.name,
      initials: member.initials,
      department: member.department || DEFAULT_DEPARTMENT,
      color_bg: member.color.bg,
      color_text: member.color.text,
    });
    if (member.timeOff?.length) {
      await supabase
        .from("time_off")
        .insert(member.timeOff.map((t) => ({ id: t.id, team_member_id: member.id, start_date: t.start, end_date: t.end })));
    }
  }
  // framer-motion's Reorder.Group hands back the full array in its new
  // order — persist that as each row's position so it survives a refetch.
  async function reorderTeam(newTeam) {
    await Promise.all(newTeam.map((t, i) => supabase.from("team_members").update({ sort_order: i }).eq("id", t.id)));
  }

  async function addTimeOff(memberId, range) {
    await supabase.from("time_off").insert({
      team_member_id: memberId,
      start_date: range.start,
      end_date: range.end,
      reason: range.reason || null,
    });
  }
  async function updateTimeOff(memberId, timeOffId, patch) {
    const row = {};
    if (patch.start !== undefined) row.start_date = patch.start;
    if (patch.end !== undefined) row.end_date = patch.end;
    if (patch.reason !== undefined) row.reason = patch.reason || null;
    await supabase.from("time_off").update(row).eq("id", timeOffId);
  }
  async function removeTimeOff(memberId, timeOffId) {
    await supabase.from("time_off").delete().eq("id", timeOffId);
  }

  // ---- company-wide events/holidays (not tied to any one teammate) ----
  async function addCompanyEvent(name, range) {
    await supabase.from("company_events").insert({ name, start_date: range.start, end_date: range.end });
  }
  async function updateCompanyEvent(id, patch) {
    const row = {};
    if (patch.name !== undefined) row.name = patch.name;
    if (patch.start !== undefined) row.start_date = patch.start;
    if (patch.end !== undefined) row.end_date = patch.end;
    await supabase.from("company_events").update(row).eq("id", id);
  }
  async function removeCompanyEvent(id) {
    await supabase.from("company_events").delete().eq("id", id);
  }

  // ---- locations + phases ----
  // New locations slot themselves in chronologically among the current
  // active order (by their earliest Install/Go-Live date) rather than
  // always landing at the end — that keeps the "soonest first" default
  // useful even after someone's manually dragged the rest into a custom
  // order, instead of re-sorting everything by date on every add.
  // deal_amount and the HubSpot info columns only exist once their
  // migrations have run; until then a location insert carrying them would
  // fail outright, so retry without them rather than blocking "add to
  // calendar" on a SQL step.
  async function insertLocationRow(row) {
    const first = await supabase.from("locations").insert(row).select().single();
    const optional = ["deal_amount", ...HUBSPOT_INFO_COLUMNS].filter((c) => c in row);
    const msg = first.error?.message || "";
    if (first.error && optional.some((c) => msg.includes(c))) {
      const rest = { ...row };
      for (const c of optional) delete rest[c];
      return supabase.from("locations").insert(rest).select().single();
    }
    return first;
  }

  async function addLocation(loc) {
    const activeLocs = data.locations.filter((l) => !l.archived);
    const newDate = earliestScheduleDate(loc.phases || []);
    let insertAt = activeLocs.length;
    for (let i = 0; i < activeLocs.length; i++) {
      const d = earliestScheduleDate(activeLocs[i].phases);
      if (newDate && (!d || newDate < d)) {
        insertAt = i;
        break;
      }
    }
    const { data: inserted, error } = await insertLocationRow({
      ...locationToRow(loc),
      hubspot_deal_id: loc.hubspotDealId ?? null,
      ...(loc.dealAmount != null ? { deal_amount: loc.dealAmount } : {}),
      ...(loc.hubspotDealId ? hubspotInfoToRow(loc) : {}),
      archived: false,
      sort_order: insertAt,
    });
    if (error || !inserted) {
      // Fails silently otherwise — someone just sees "nothing happened"
      // with no clue a migration is missing or a write got rejected.
      window.alert(`Couldn't add the location: ${error?.message || "unknown error"}`);
      return;
    }
    if (loc.phases?.length) {
      await supabase.from("phases").insert(loc.phases.map((p) => ({ ...phaseToRow(p), location_id: inserted.id })));
    }
    // Make room by shifting everything from the insertion point down one slot.
    const toShift = activeLocs.slice(insertAt);
    await Promise.all(
      toShift.map((l, i) => supabase.from("locations").update({ sort_order: insertAt + i + 1 }).eq("id", l.id))
    );
  }

  // framer-motion's Reorder.Group hands back the full active-locations array
  // in its new order — persist that as each row's position so a manual drag
  // sticks instead of snapping back to date order on the next refetch.
  async function reorderLocations(newLocations) {
    await Promise.all(newLocations.map((l, i) => supabase.from("locations").update({ sort_order: i }).eq("id", l.id)));
  }

  // Only touches the one phase being changed — no auto-cascading sibling
  // phases here, since this is the mutator behind dragging/editing directly
  // on the calendar, where nudging one bar shouldn't silently reshuffle the
  // others in that location. Cascading still happens in AddLocationForm's
  // own local state, which is a deliberate "lay out the whole pipeline" tool.
  async function updatePhase(locId, phaseId, patch) {
    const loc = data.locations.find((l) => l.id === locId);
    const phase = loc?.phases.find((p) => p.id === phaseId);
    if (!phase) return;
    const next = { ...phase, ...patch };
    // Never save an inverted range — it renders as a 1-day sliver that no
    // drag can fix (every new end lands "before the start" and is refused).
    if (("start" in patch || "end" in patch) && next.end < next.start) return;
    await supabase.from("phases").update(phaseToRow(next)).eq("id", phaseId);
  }

  async function shiftPhasesByIds(phaseIds, deltaDays) {
    const idSet = new Set(phaseIds);
    const all = data.locations.flatMap((l) => l.phases).filter((p) => idSet.has(p.id));
    await Promise.all(
      all.map((p) => {
        const start = new Date(p.start);
        start.setDate(start.getDate() + deltaDays);
        const end = new Date(p.end);
        end.setDate(end.getDate() + deltaDays);
        const iso = (d) => d.toISOString().slice(0, 10);
        return supabase.from("phases").update({ start_date: iso(start), end_date: iso(end) }).eq("id", p.id);
      })
    );
  }

  async function deletePhase(locId, phaseId) {
    await supabase.from("phases").delete().eq("id", phaseId);
  }
  // Keeps the original id so anything else that referenced it (unlikely,
  // but cheap to preserve) still resolves correctly after an undo.
  async function restorePhase(locId, phase) {
    await supabase.from("phases").insert({ id: phase.id, location_id: locId, ...phaseToRow(phase) });
  }

  // Copies a phase onto a different location — a fresh row (new id), left
  // in the source location untouched. Resets done/conflict-acknowledged
  // since those are specific to the original site, not the new one.
  async function duplicatePhase(phase, targetLocationId) {
    await supabase
      .from("phases")
      .insert({ location_id: targetLocationId, ...phaseToRow({ ...phase, done: false, conflictAcknowledged: false }) });
  }

  async function setArchived(locId, archived) {
    const patch = { archived };
    if (archived) {
      // Freeze this location's checklist exactly as it stands right now —
      // future template edits (adding/removing tasks) must never reach back
      // and change an already-launched location's record.
      patch.checklist_snapshot = data.locations.find((l) => l.id === locId)?.checklist ?? null;
    } else {
      // Un-archiving resumes live template tracking.
      patch.checklist_snapshot = null;
    }
    await supabase.from("locations").update(patch).eq("id", locId);
    // Archiving force-completes every phase (so the checkbox reads as done);
    // restoring has to put them back to not-done, or the checkbox stays
    // checked forever even though the location is back in the active list.
    // The one place that needs each phase's true prior state back (undoing
    // an archive within the 60s undo window) re-applies it right after this
    // call — see setArchived's caller in ProjectTracker.jsx.
    await supabase.from("phases").update({ done: archived }).eq("location_id", locId);
  }

  async function setStageOverride(locId, stage) {
    await supabase.from("locations").update({ stage_override: stage }).eq("id", locId);
  }

  async function setOnHold(locId, onHold) {
    await supabase.from("locations").update({ on_hold: onHold }).eq("id", locId);
  }

  // The "mark everything complete and move to Launched Locations" shortcut —
  // checks off every remaining checklist item and archives in one go. Builds
  // the frozen snapshot from the just-completed checklist directly instead
  // of going through setArchived's own snapshot read, since that reads
  // React state which wouldn't reflect these same-call writes yet.
  async function markLocationComplete(locId) {
    const loc = data.locations.find((l) => l.id === locId);
    if (!loc) return;
    const remaining = loc.checklist.filter((item) => !item.done);
    await Promise.all(
      remaining.map((item) =>
        supabase
          .from("checklist_progress")
          .upsert({ location_id: locId, checklist_item_id: item.itemId, done: true }, { onConflict: "location_id,checklist_item_id" })
      )
    );
    const completedChecklist = loc.checklist.map((item) => ({ ...item, done: true }));
    await supabase.from("locations").update({ archived: true, checklist_snapshot: completedChecklist }).eq("id", locId);
    await supabase.from("phases").update({ done: true }).eq("location_id", locId);
  }

  async function updateLocation(locId, patch) {
    const { phases, ...rest } = patch;
    if (Object.keys(rest).length) {
      await supabase.from("locations").update(locationToRow({ ...data.locations.find((l) => l.id === locId), ...rest })).eq("id", locId);
    }
    if (phases) {
      await syncLocationPhases(locId, phases);
    }
  }

  // Stamps an existing location with its HubSpot deal (and that deal's
  // amount when known). Used to heal garages split off a deal before splits
  // carried the link over.
  async function setLocationDeal(locId, { hubspotDealId, dealAmount }) {
    const row = { hubspot_deal_id: hubspotDealId };
    if (dealAmount != null) row.deal_amount = dealAmount;
    const { error } = await supabase.from("locations").update(row).eq("id", locId);
    if (error && "deal_amount" in row && /deal_amount/.test(error.message || "")) {
      await supabase.from("locations").update({ hubspot_deal_id: hubspotDealId }).eq("id", locId);
    }
  }

  async function deleteLocation(locId) {
    await supabase.from("locations").delete().eq("id", locId);
  }
  // Deleting a location cascades to its phases (FK), so restoring has to
  // re-insert both — same ids, so it lands back exactly as it was.
  async function restoreLocation(location) {
    await insertLocationRow({
      id: location.id,
      ...locationToRow(location),
      hubspot_deal_id: location.hubspotDealId ?? null,
      ...(location.dealAmount != null ? { deal_amount: location.dealAmount } : {}),
      ...(location.hubspotDealId ? hubspotInfoToRow(location) : {}),
      archived: location.archived,
      checklist_snapshot: location.archived ? location.checklist : null,
    });
    if (location.phases?.length) {
      await supabase
        .from("phases")
        .insert(location.phases.map((p) => ({ id: p.id, location_id: location.id, ...phaseToRow(p) })));
    }
  }

  // ---- sales queue ----
  async function addQueueItem(item) {
    await supabase.from("queue_items").insert({
      name: item.name,
      place: item.place || "",
      lanes: item.lanes ?? null,
      access_type: item.accessType ?? null,
      contract_state: item.contractState || "In Progress",
      potential_go_live_date: item.potentialGoLiveDate || null,
      sales_rep: item.salesRep ?? null,
      property_management: item.propertyManagement ?? null,
      ownership: item.ownership ?? null,
      has_onsite_staff: !!item.hasOnsiteStaff,
      hubspot_deal_id: item.hubspotDealId ?? null,
      hubspot_stage: item.hubspotStage ?? null,
      garage_type: item.garageType ?? null,
      number_of_parking_spaces: item.numberOfParkingSpaces ?? null,
      property_type: item.propertyType ?? null,
      incumbent_operator: item.incumbentOperator ?? null,
      deal_amount: item.dealAmount ?? null,
      contract_signed_date: item.contractSignedDate || null,
      sales_group: item.salesGroup || null,
    });
  }
  // Re-inserts a removed queue item with its original id — same "undo my
  // last action" pattern as restoreLocation/restoreChecklistItem.
  async function restoreQueueItem(item) {
    await supabase.from("queue_items").insert({
      id: item.id,
      name: item.name,
      place: item.place || "",
      lanes: item.lanes ?? null,
      access_type: item.accessType ?? null,
      contract_state: item.contractState || "In Progress",
      potential_go_live_date: item.potentialGoLiveDate || null,
      sales_rep: item.salesRep ?? null,
      property_management: item.propertyManagement ?? null,
      ownership: item.ownership ?? null,
      has_onsite_staff: !!item.hasOnsiteStaff,
      hubspot_deal_id: item.hubspotDealId ?? null,
      hubspot_stage: item.hubspotStage ?? null,
      garage_type: item.garageType ?? null,
      number_of_parking_spaces: item.numberOfParkingSpaces ?? null,
      property_type: item.propertyType ?? null,
      incumbent_operator: item.incumbentOperator ?? null,
      deal_amount: item.dealAmount ?? null,
      contract_signed_date: item.contractSignedDate || null,
      sales_group: item.salesGroup || null,
      ...Object.fromEntries(Object.entries(hardwareToRow(item)).filter(([, v]) => v != null)),
    });
  }
  async function addSalesRep(name) {
    const trimmed = name.trim();
    if (!trimmed) return;
    if (salesRepRows.some((r) => r.name.toLowerCase() === trimmed.toLowerCase())) return;
    await supabase.from("sales_reps").insert({ name: trimmed });
  }
  async function updateQueueItem(id, patch) {
    const row = {};
    if (patch.name !== undefined) row.name = patch.name;
    if (patch.place !== undefined) row.place = patch.place;
    if (patch.lanes !== undefined) row.lanes = patch.lanes;
    if (patch.accessType !== undefined) row.access_type = patch.accessType;
    if (patch.contractState !== undefined) row.contract_state = patch.contractState;
    if (patch.potentialGoLiveDate !== undefined) row.potential_go_live_date = patch.potentialGoLiveDate || null;
    if (patch.salesRep !== undefined) row.sales_rep = patch.salesRep;
    if (patch.propertyManagement !== undefined) row.property_management = patch.propertyManagement;
    if (patch.ownership !== undefined) row.ownership = patch.ownership;
    if (patch.hasOnsiteStaff !== undefined) row.has_onsite_staff = patch.hasOnsiteStaff;
    if (patch.hubspotStage !== undefined) row.hubspot_stage = patch.hubspotStage;
    if (patch.salesGroup !== undefined) row.sales_group = patch.salesGroup || null;
    if (patch.garageType !== undefined) row.garage_type = patch.garageType;
    if (patch.numberOfParkingSpaces !== undefined) row.number_of_parking_spaces = patch.numberOfParkingSpaces;
    if (patch.propertyType !== undefined) row.property_type = patch.propertyType;
    if (patch.incumbentOperator !== undefined) row.incumbent_operator = patch.incumbentOperator;
    if (patch.dealAmount !== undefined) row.deal_amount = patch.dealAmount;
    if (patch.contractSignedDate !== undefined) row.contract_signed_date = patch.contractSignedDate || null;
    await supabase.from("queue_items").update(row).eq("id", id);
  }
  async function removeQueueItem(id) {
    await supabase.from("queue_items").delete().eq("id", id);
  }

  async function promoteQueueItem(queueItem, { name, place, phases, contractor, hasOnsiteStaff, salesPersonId }) {
    const { data: inserted, error } = await insertLocationRow({
        name,
        place,
        archived: false,
        lanes: queueItem.lanes ?? null,
        access_type: queueItem.accessType ?? null,
        sales_rep: queueItem.salesRep ?? null,
        property_management: queueItem.propertyManagement ?? null,
        ownership: queueItem.ownership ?? null,
        contractor: contractor || "Task Force",
        has_onsite_staff: !!hasOnsiteStaff,
        sales_person_id: salesPersonId && salesPersonId !== UNASSIGNED ? salesPersonId : null,
        hubspot_deal_id: queueItem.hubspotDealId ?? null,
        ...(queueItem.dealAmount != null ? { deal_amount: queueItem.dealAmount } : {}),
        ...hubspotInfoToRow(queueItem),
      });
    if (error || !inserted) {
      window.alert(`Couldn't add to the calendar: ${error?.message || "unknown error"}`);
      return;
    }
    if (phases?.length) {
      await supabase.from("phases").insert(phases.map((p) => ({ ...phaseToRow(p), location_id: inserted.id })));
    }
    await supabase.from("queue_items").delete().eq("id", queueItem.id);
  }

  // Sends only the changed fields so two people editing different fields on
  // the same location's task (e.g. one checks it off while another types a
  // note) don't clobber each other via a stale-local-state merge.
  async function updateChecklistItem(locationId, itemId, patch) {
    const row = { location_id: locationId, checklist_item_id: itemId };
    if (patch.done !== undefined) row.done = patch.done;
    if (patch.assigneeId !== undefined) row.assignee_id = !patch.assigneeId || patch.assigneeId === UNASSIGNED ? null : patch.assigneeId;
    if (patch.notes !== undefined) row.notes = patch.notes || null;
    if (patch.links !== undefined) row.links = patch.links;
    if (patch.excluded !== undefined) row.excluded = patch.excluded;
    // Show the change right away instead of waiting for the realtime
    // round trip + full refetch (seconds on a busy dashboard, which made a
    // ticked task look like it did nothing). The refetch then confirms it.
    setProgressRows((rows) => {
      const i = rows.findIndex((r) => r.location_id === locationId && r.checklist_item_id === itemId);
      if (i === -1) return [...rows, { done: false, excluded: false, links: [], ...row }];
      return rows.map((r, j) => (j === i ? { ...r, ...row } : r));
    });
    const { error } = await supabase.from("checklist_progress").upsert(row, { onConflict: "location_id,checklist_item_id" });
    if (error) {
      window.alert(`Couldn't save that change: ${error.message}`);
      refetchAll();
    }
  }

  // ---- checklist template (affects every non-archived location live —
  // archived locations are frozen via checklist_snapshot and never see this) ----
  // locationId, when passed, scopes the new task to just that one location
  // instead of adding it to the shared template for everyone — how the
  // per-location "Add task" row works, as opposed to Manage Template's.
  async function addChecklistItem({ stage, category, task, timing, notes, locationId }) {
    const maxOrder = templateRows.reduce((max, t) => Math.max(max, t.sort_order ?? 0), -1) + 1;
    const { error } = await supabase.from("checklist_items").insert({
      stage,
      category: category || null,
      task,
      timing: timing || null,
      notes: notes || null,
      sort_order: maxOrder,
      location_id: locationId || null,
    });
    if (error) window.alert(`Couldn't add the task: ${error.message}`);
  }
  // Bulk-removes every shared-template task in one stage+category — used by
  // Manage Template to delete a whole category at once. Never touches a
  // location-only task (those aren't part of "the template").
  async function removeChecklistCategory(stageN, category) {
    const ids = templateRows
      .filter((t) => t.stage === stageN && (t.category || "") === (category || "") && !t.location_id)
      .map((t) => t.id);
    if (ids.length) await supabase.from("checklist_items").delete().in("id", ids);
  }
  // Renames a category by relabeling every shared-template task currently
  // in it — there's no separate "category" row to edit, the grouping is
  // just whatever string these tasks share. Never touches a location-only
  // task even if it happens to share the same category name.
  async function renameChecklistCategory(stageN, category, newCategory) {
    const ids = templateRows
      .filter((t) => t.stage === stageN && (t.category || "") === (category || "") && !t.location_id)
      .map((t) => t.id);
    if (ids.length) await supabase.from("checklist_items").update({ category: newCategory || null }).in("id", ids);
  }
  // Edits the shared template's own instructions text for a task — unlike
  // updateChecklistItem above (per-location progress), this changes what
  // every non-archived location sees for that task.
  async function updateChecklistTemplateItem(itemId, patch) {
    const row = {};
    if (patch.task !== undefined) row.task = patch.task;
    if (patch.timing !== undefined) row.timing = patch.timing || null;
    if (patch.notes !== undefined) row.notes = patch.notes || null;
    if (patch.referenceLinks !== undefined) row.links = patch.referenceLinks;
    if (patch.attachments !== undefined) row.attachments = patch.attachments;
    await supabase.from("checklist_items").update(row).eq("id", itemId);
  }
  async function removeChecklistItem(itemId) {
    await supabase.from("checklist_items").delete().eq("id", itemId);
  }
  // Restores just the task definition — any per-location progress that
  // existed for it before deletion cascaded away with the row, which is
  // fine since this undo covers "oops, deleted the wrong task" right after
  // adding it, not recovering a long-lived task's history.
  async function restoreChecklistItem(item) {
    await supabase.from("checklist_items").insert({
      id: item.itemId,
      stage: item.stage,
      category: item.category || null,
      task: item.task,
      timing: item.timing || null,
      notes: item.instructions || null,
      links: item.referenceLinks || [],
      attachments: item.attachments || [],
      sort_order: item.sortOrder ?? 0,
      location_id: item.locationId || null,
    });
  }

  // Reorders the sub-categories within one stage (e.g. Internet, Signage,
  // Staffing under Onboarding) by reassigning sort_order across just that
  // stage's own items — the new category order decides which items land on
  // which of that stage's existing sort_order slots, so nothing outside
  // this one stage is touched. Each category's internal item order (by its
  // current sort_order) is preserved.
  async function reorderChecklistCategories(stageN, newCategoryOrder) {
    const stageItems = templateRows.filter((t) => t.stage === stageN);
    const slots = stageItems.map((t) => t.sort_order).sort((a, b) => a - b);
    const byCategory = new Map();
    for (const t of stageItems) {
      const cat = t.category || "";
      if (!byCategory.has(cat)) byCategory.set(cat, []);
      byCategory.get(cat).push(t);
    }
    for (const list of byCategory.values()) list.sort((a, b) => a.sort_order - b.sort_order);
    const flattened = newCategoryOrder.flatMap((cat) => byCategory.get(cat) || []);
    await Promise.all(flattened.map((t, i) => supabase.from("checklist_items").update({ sort_order: slots[i] }).eq("id", t.id)));
  }

  // Reorders individual tasks within one stage+category — a template edit,
  // so (like adding/removing tasks) it affects every non-archived location,
  // not just the one you're looking at. Only reassigns sort_order among
  // that same category's own items, leaving every other category/stage's
  // ordering untouched.
  async function reorderChecklistTasks(stageN, category, newItemIdOrder) {
    const groupItems = templateRows.filter((t) => t.stage === stageN && (t.category || "") === (category || ""));
    const slots = groupItems.map((t) => t.sort_order).sort((a, b) => a - b);
    const byId = new Map(groupItems.map((t) => [t.id, t]));
    const ordered = newItemIdOrder.map((id) => byId.get(id)).filter(Boolean);
    await Promise.all(ordered.map((t, i) => supabase.from("checklist_items").update({ sort_order: slots[i] }).eq("id", t.id)));
  }

  return {
    data,
    loaded,
    addTeammate,
    updateTeammate,
    removeTeammate,
    restoreTeammate,
    reorderTeam,
    addTimeOff,
    updateTimeOff,
    removeTimeOff,
    addCompanyEvent,
    updateCompanyEvent,
    removeCompanyEvent,
    addLocation,
    reorderLocations,
    updatePhase,
    shiftPhasesByIds,
    deletePhase,
    restorePhase,
    duplicatePhase,
    setArchived,
    updateLocation,
    setLocationDeal,
    deleteLocation,
    restoreLocation,
    addQueueItem,
    addSalesRep,
    updateQueueItem,
    removeQueueItem,
    restoreQueueItem,
    promoteQueueItem,
    updateChecklistItem,
    addChecklistItem,
    updateChecklistTemplateItem,
    removeChecklistItem,
    removeChecklistCategory,
    renameChecklistCategory,
    restoreChecklistItem,
    reorderChecklistCategories,
    reorderChecklistTasks,
    setStageOverride,
    setOnHold,
    markLocationComplete,
  };
}
