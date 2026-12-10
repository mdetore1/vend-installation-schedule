// "Download calendar" — pick a start and end month, then download (or copy)
// a slide-ready PNG of the whole calendar for that range.
import { useEffect, useRef, useState } from "react";
import { Check, Copy, Download, ImageDown } from "lucide-react";
import { defaultCalendarRange, renderCalendarImage } from "../../lib/calendarImage";

export default function CalendarDownloadButton({ locations, groups, team, companyEvents, includeTimeOff = true, includeInternal = true }) {
  const [open, setOpen] = useState(false);
  const [range, setRange] = useState(defaultCalendarRange);
  const [busy, setBusy] = useState(null);       // "download" | "copy" | null
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState("");
  const ref = useRef(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e) => { if (!ref.current?.contains(e.target)) setOpen(false); };
    const onKey = (e) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onDown); document.removeEventListener("keydown", onKey); };
  }, [open]);

  const invalid = !range.startMonth || !range.endMonth || range.endMonth < range.startMonth;

  const render = () => renderCalendarImage({ locations, groups, team, companyEvents, includeTimeOff, includeInternal, ...range });

  async function download() {
    setBusy("download"); setError("");
    try {
      const blob = await render();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `installation-calendar-${range.startMonth}-to-${range.endMonth}.png`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) {
      setError(e?.message || "Couldn't create the image.");
    } finally { setBusy(null); }
  }

  async function copy() {
    setBusy("copy"); setError("");
    try {
      // pass the promise straight in so Safari keeps the click's permission
      await navigator.clipboard.write([new ClipboardItem({ "image/png": render() })]);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setError("Your browser blocked copying — use Download instead.");
    } finally { setBusy(null); }
  }

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className={`inline-flex items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-xs font-semibold transition ${
          open ? "border-vend-black text-vend-black" : "border-concrete-300 text-slate-500 hover:border-vend-black hover:text-vend-black"
        }`}
      >
        <ImageDown size={13} /> Download calendar
      </button>
      {open && (
        <div className="absolute left-0 top-full z-[70] mt-2 w-72 rounded-xl border border-concrete-200 bg-white p-4 shadow-xl">
          <p className="mb-3 text-sm font-bold text-vend-black">Calendar image</p>
          <div className="grid grid-cols-2 gap-2">
            <label className="text-xs font-semibold text-slate-400">
              From
              <input type="month" value={range.startMonth}
                onChange={(e) => setRange((r) => ({ ...r, startMonth: e.target.value }))}
                className="mt-1 w-full rounded-lg border border-concrete-300 bg-white px-2 py-1.5 text-sm text-vend-black" />
            </label>
            <label className="text-xs font-semibold text-slate-400">
              Through
              <input type="month" value={range.endMonth}
                onChange={(e) => setRange((r) => ({ ...r, endMonth: e.target.value }))}
                className="mt-1 w-full rounded-lg border border-concrete-300 bg-white px-2 py-1.5 text-sm text-vend-black" />
            </label>
          </div>
          {invalid && <p className="mt-2 text-xs font-semibold text-alert-600">“Through” must be the same month as “From” or later.</p>}
          {error && <p className="mt-2 text-xs font-semibold text-alert-600">{error}</p>}
          <div className="mt-3 flex gap-2">
            <button type="button" onClick={download} disabled={invalid || !!busy}
              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-full bg-vend-black px-3 py-2 text-xs font-semibold text-white transition hover:opacity-90 disabled:opacity-40">
              <Download size={13} /> {busy === "download" ? "Creating…" : "Download PNG"}
            </button>
            <button type="button" onClick={copy} disabled={invalid || !!busy}
              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-full border border-concrete-300 px-3 py-2 text-xs font-semibold text-slate-500 transition hover:border-vend-black hover:text-vend-black disabled:opacity-40">
              {copied ? <><Check size={13} /> Copied</> : <><Copy size={13} /> {busy === "copy" ? "Copying…" : "Copy image"}</>}
            </button>
          </div>
          <p className="mt-2 text-[11px] leading-snug text-slate-400">Uses the locations currently shown (filters apply). Paste straight into Google Slides.</p>
        </div>
      )}
    </div>
  );
}
