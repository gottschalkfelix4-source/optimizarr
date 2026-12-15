/** The file browser: filter, inspect, and queue individual files. */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ChevronLeft,
  ChevronRight,
  Eye,
  EyeOff,
  FileVideo,
  Microscope,
  Play,
  Search,
  TerminalSquare,
  SlidersHorizontal,
  Zap,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { endpoints, type AnalysisResult, type DryRunResult, type MediaFile } from "../lib/api";
import {
  bytes,
  bitrate,
  clampPage,
  confidenceLabel,
  duration,
  hdrChip,
  hdrLabel,
  ignoreAction,
  isDolbyVision,
  percent,
  qualityLabel,
  relativeTime,
  resolutionLabel,
  STATE_LABELS,
  number,
} from "../lib/format";
import { useToast } from "../lib/live";
import {
  Callout,
  EmptyState,
  ErrorState,
  Modal,
  Panel,
  Select,
  Skeleton,
  Spinner,
  StateBadge,
  cn,
} from "../components/ui";

const STATE_FILTERS = [
  { value: "candidate", label: "Kandidaten" },
  { value: "all", label: "Alle" },
  { value: "actionable", label: "In Arbeit" },
  { value: "done", label: "Konvertiert" },
  { value: "skipped", label: "Übersprungen" },
  { value: "failed", label: "Fehler" },
  { value: "ignored", label: "Ignoriert" },
  { value: "new", label: "Noch nicht analysiert" },
];

/** States the rules keep out of the queue; a click can still force them in. */
const FORCEABLE_STATES = new Set(["skipped", "ignored", "failed", "new", "probed"]);

const SORT_OPTIONS = [
  { value: "saving", label: "Ersparnis (absolut)" },
  { value: "saving_pct", label: "Ersparnis (Prozent)" },
  { value: "size", label: "Dateigröße" },
  { value: "duration", label: "Laufzeit" },
  { value: "analyzed", label: "Zuletzt analysiert" },
  { value: "name", label: "Name" },
];

/** Pushed with the history entry that opens a file, so closing can go back. */
const FILE_MODAL_STATE = { fileModal: true };

export default function Library() {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const location = useLocation();
  const { push } = useToast();
  const queryClient = useQueryClient();

  const [state, setState] = useState("candidate");
  const [sort, setSort] = useState("saving");
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [libraryId, setLibraryId] = useState<string>("");
  const [page, setPage] = useState(1);
  // Selected file -> its estimated saving.  Kept across pages, so the sum
  // covers every selected file, not only those on the page in view.
  const [selected, setSelected] = useState<Map<number, { saving: number; force: boolean }>>(new Map());
  const selectable = (file: MediaFile) => file.state === "candidate" || FORCEABLE_STATES.has(file.state);
  const selection = (file: MediaFile) => ({ saving: file.estimated_saving_bytes, force: file.ignored || file.state !== "candidate" });

  // The open file lives in the URL (?file=), so the browser's back button
  // closes the dialog and links from other pages open it directly.
  const fileParam = Number(params.get("file"));
  const detailId = Number.isInteger(fileParam) && fileParam > 0 ? fileParam : null;
  const openDetail = (id: number) => {
    const next = new URLSearchParams(params);
    next.set("file", String(id));
    setParams(next, { state: FILE_MODAL_STATE });
  };
  const closeDetail = () => {
    if ((location.state as typeof FILE_MODAL_STATE | null)?.fileModal) {
      navigate(-1);
      return;
    }
    const next = new URLSearchParams(params);
    next.delete("file");
    setParams(next, { replace: true });
  };

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedSearch(search), 350);
    return () => window.clearTimeout(timer);
  }, [search]);

  useEffect(() => setPage(1), [state, sort, debouncedSearch, libraryId]);

  const { data: libraries } = useQuery({
    queryKey: ["library", "paths"],
    queryFn: endpoints.libraryPaths,
  });

  const { data, isLoading, isFetching, isError, error, refetch } = useQuery({
    queryKey: ["files", state, sort, debouncedSearch, libraryId, page],
    queryFn: ({ signal }) =>
      endpoints.files(
        {
          state,
          sort,
          search: debouncedSearch,
          library_id: libraryId || undefined,
          page,
          page_size: 50,
        },
        { signal },
      ),
    placeholderData: (prev) => prev,
  });

  // Files leave the filter (converted, ignored, queued elsewhere) and the last
  // page can disappear under the reader - step back instead of showing nothing.
  useEffect(() => {
    if (!data) return;
    const clamped = clampPage(page, data.pages);
    if (clamped !== page) setPage(clamped);
  }, [data, page]);

  const enqueue = useMutation({
    mutationFn: ({ fileIds, force = false }: { fileIds: number[]; force?: boolean }) => endpoints.enqueue({ file_ids: fileIds, force }),
    onSuccess: (result) => {
      push(result.message, result.added ? "success" : "info");
      setSelected(new Map());
      queryClient.invalidateQueries({ queryKey: ["files"] });
      queryClient.invalidateQueries({ queryKey: ["jobs"] });
    },
    onError: (e: Error) => push(e.message, "error"),
  });

  const ignore = useMutation({
    mutationFn: ({ id, ignored }: { id: number; ignored: boolean }) =>
      endpoints.ignoreFile(id, ignored),
    onSuccess: (_result, { ignored }) => {
      queryClient.invalidateQueries({ queryKey: ["files"] });
      queryClient.invalidateQueries({ queryKey: ["stats"] });
      queryClient.invalidateQueries({ queryKey: ["series"] });
      queryClient.invalidateQueries({ queryKey: ["movies"] });
      queryClient.invalidateQueries({ queryKey: ["jobs"] });
      push(ignored ? "Datei wird ignoriert." : "Datei wird wieder berücksichtigt.", "success");
    },
    onError: (e: Error) => push(e.message, "error"),
  });

  const items = data?.items ?? [];
  const selectableItems = items.filter(selectable);
  const allSelected = selectableItems.length > 0 && selectableItems.every((f) => selected.has(f.id));

  useEffect(() => {
    setSelected((prev) => {
      const next = new Map(prev);
      for (const file of items) {
        if (!next.has(file.id)) continue;
        if (!selectable(file)) next.delete(file.id);
        else next.set(file.id, selection(file));
      }
      return next;
    });
  }, [data]);

  const toggleAll = () => {
    setSelected((prev) => {
      const next = new Map(prev);
      if (allSelected) selectableItems.forEach((f) => next.delete(f.id));
      else selectableItems.forEach((f) => next.set(f.id, selection(f)));
      return next;
    });
  };

  const toggleOne = (file: MediaFile) =>
    setSelected((prev) => {
      const next = new Map(prev);
      if (next.has(file.id)) next.delete(file.id);
      else if (selectable(file)) next.set(file.id, selection(file));
      return next;
    });

  const selectedSaving = useMemo(
    () => [...selected.values()].reduce((sum, entry) => sum + (entry.force ? 0 : Math.max(0, entry.saving)), 0),
    [selected],
  );
  const selectedElsewhere = useMemo(
    () => [...selected.keys()].filter((id) => !items.some((f) => f.id === id)).length,
    [selected, items],
  );
  const candidates = [...selected].filter(([, entry]) => !entry.force).map(([id]) => id);
  const excluded = [...selected].filter(([, entry]) => entry.force).map(([id]) => id);

  return (
    <div className="space-y-4">
      {/* ---------------- filters ---------------- */}
      <div className="panel flex flex-wrap items-center gap-3 p-3">
        <div className="relative min-w-[200px] flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-ink-500" />
          <input
            className="field pl-9"
            placeholder="Nach Dateiname oder Ordner suchen …"
            aria-label="Dateien durchsuchen"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <div className="w-44">
          <Select value={state} onChange={setState} options={STATE_FILTERS} ariaLabel="Status" />
        </div>
        <div className="w-52">
          <Select value={sort} onChange={setSort} options={SORT_OPTIONS} ariaLabel="Sortierung" />
        </div>
        {(libraries?.length ?? 0) > 1 && (
          <div className="w-44">
            <Select
              value={libraryId}
              onChange={setLibraryId}
              ariaLabel="Bibliotheksordner"
              options={[
                { value: "", label: "Alle Ordner" },
                ...(libraries ?? []).map((l) => ({ value: String(l.id), label: l.name })),
              ]}
            />
          </div>
        )}
      </div>

      {/* ---------------- summary / bulk bar ---------------- */}
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <span className="text-ink-400">
          {number(data?.total ?? 0)} Dateien
          {data?.aggregate.potential_saving ? (
            <>
              {" · "}
              <span className="text-save-400">
                {bytes(data.aggregate.potential_saving)} Sparpotenzial
              </span>
            </>
          ) : null}
        </span>
        {isFetching && <Spinner className="size-3.5 text-ink-500" />}

        {selected.size > 0 && (
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <span className="text-ink-300">
              {number(selected.size)} ausgewählt
              {selectedElsewhere > 0 && (
                <span className="text-ink-500"> (davon {number(selectedElsewhere)} auf anderen Seiten)</span>
              )}
              {selectedSaving > 0 && (
                <span className="text-save-400"> · ca. {bytes(selectedSaving)} Ersparnis</span>
              )}
            </span>
            <button className="btn-ghost btn-sm" onClick={() => setSelected(new Map())}>
              Auswahl aufheben
            </button>
            {candidates.length > 0 && <button
              className="btn-primary btn-sm"
              onClick={() => enqueue.mutate({ fileIds: candidates })}
              disabled={enqueue.isPending}
            >
              {enqueue.isPending ? <Spinner className="size-3.5" /> : <Play className="size-3.5" aria-hidden="true" />}
              {excluded.length ? `Kandidaten konvertieren (${candidates.length})` : "Konvertieren"}
            </button>}
            {excluded.length > 0 && <button
              className="btn-ghost btn-sm"
              onClick={() => enqueue.mutate({ fileIds: excluded, force: true })}
              disabled={enqueue.isPending}
              title="Ignorieren und Analyseentscheidung für diese Auswahl ausdrücklich übergehen"
            >
              <Zap className="size-3.5" aria-hidden="true" /> Konvertieren erzwingen ({excluded.length})
            </button>}
          </div>
        )}
      </div>

      {/* ---------------- table ---------------- */}
      <Panel bodyClassName="p-0">
        {isError && !data ? (
          <ErrorState error={error} onRetry={() => refetch()} title="Dateien konnten nicht geladen werden" />
        ) : isLoading ? (
          <div className="space-y-2 p-4">
            {Array.from({ length: 8 }).map((_, i) => (
              <Skeleton key={i} className="h-12" />
            ))}
          </div>
        ) : items.length === 0 ? (
          <EmptyState
            icon={<FileVideo className="size-8" />}
            title="Keine Dateien gefunden"
            description={
              state === "candidate"
                ? "Optimizarr hat noch keine lohnenden Kandidaten gefunden. Starte einen Scan oder senke die Mindestersparnis in den Einstellungen."
                : "Passe die Filter an oder starte einen Bibliotheks-Scan."
            }
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[900px] text-sm">
              <thead>
                <tr className="border-b border-ink-800 text-left text-xs uppercase tracking-wide text-ink-500">
                  <th className="w-10 px-4 py-3">
                    <input
                      type="checkbox"
                      checked={allSelected}
                      disabled={selectableItems.length === 0}
                      onChange={toggleAll}
                      className="size-4 cursor-pointer rounded border-ink-600 bg-ink-800 accent-brand-500"
                      aria-label="Alle auf dieser Seite auswählen"
                    />
                  </th>
                  <th className="w-[38%] px-2 py-3 font-medium">Datei</th>
                  <th className="w-40 px-3 py-3 font-medium">Format</th>
                  <th className="w-24 px-3 py-3 text-right font-medium">Größe</th>
                  <th className="w-24 px-3 py-3 text-right font-medium">Erwartet</th>
                  <th className="w-28 px-3 py-3 text-right font-medium">Ersparnis</th>
                  <th className="w-36 px-3 py-3 font-medium">Status</th>
                  <th className="w-24 px-3 py-3">
                    <span className="sr-only">Aktionen</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {items.map((file) => (
                  <FileRow
                    key={file.id}
                    file={file}
                    selected={selected.has(file.id)}
                    onToggle={() => toggleOne(file)}
                    onOpen={() => openDetail(file.id)}
                    onQueue={() => enqueue.mutate({ fileIds: [file.id] })}
                    onIgnore={(ignored) => ignore.mutate({ id: file.id, ignored })}
                  />
                ))}
              </tbody>
            </table>
          </div>
        )}

        {(data?.pages ?? 1) > 1 && (
          <div className="flex items-center justify-between border-t border-ink-800 px-4 py-3 text-sm">
            <span className="text-ink-400">
              Seite {data?.page} von {data?.pages}
            </span>
            <div className="flex gap-2">
              <button
                className="btn-ghost btn-sm"
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                disabled={page <= 1}
              >
                <ChevronLeft className="size-3.5" aria-hidden="true" /> Zurück
              </button>
              <button
                className="btn-ghost btn-sm"
                onClick={() => setPage((p) => Math.min(data?.pages ?? 1, p + 1))}
                disabled={page >= (data?.pages ?? 1)}
              >
                Weiter <ChevronRight className="size-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>
        )}
      </Panel>

      <FileDetail fileId={detailId} onClose={closeDetail} />
    </div>
  );
}

function FileRow({
  file,
  selected,
  onToggle,
  onOpen,
  onQueue,
  onIgnore,
}: {
  file: MediaFile;
  selected: boolean;
  onToggle: () => void;
  onOpen: () => void;
  onQueue: () => void;
  onIgnore: (ignored: boolean) => void;
}) {
  const canQueue = file.state === "candidate" && !file.ignored;
  const ignore = ignoreAction(file);
  return (
    <tr className={cn("table-row", selected && "bg-brand-600/8")}>
      <td className="px-4 py-2.5">
        <input
          type="checkbox"
          checked={selected}
          disabled={file.state !== "candidate" && !FORCEABLE_STATES.has(file.state)}
          onChange={onToggle}
          className="size-4 cursor-pointer rounded border-ink-600 bg-ink-800 accent-brand-500"
          aria-label={`${file.name} auswählen`}
        />
      </td>
      <td className="max-w-0 px-2 py-2.5">
        <button onClick={onOpen} className="block w-full text-left">
          <span className="block truncate font-medium text-ink-100" title={file.path}>
            {file.name}
          </span>
          <span className="block truncate text-xs text-ink-500" title={file.folder}>
            {file.folder}
          </span>
        </button>
      </td>
      <td className="whitespace-nowrap px-3 py-2.5 text-xs text-ink-300">
        <span className="uppercase">{file.video_codec || "?"}</span>
        <span className="mx-1 text-ink-600">·</span>
        {resolutionLabel(file.width, file.height)}
        {file.is_hdr && (
          <span
            className={cn(
              "ml-1.5 rounded px-1 text-[10px] font-medium",
              isDolbyVision(file.hdr_format)
                ? "bg-brand-500/15 text-brand-400"
                : "bg-warn-500/15 text-warn-400",
            )}
            title={hdrLabel(file.hdr_format)}
          >
            {hdrChip(file.hdr_format)}
          </span>
        )}
        <span className="mt-0.5 block text-ink-500">
          {duration(file.duration)} · {bitrate(file.video_bitrate)}
        </span>
      </td>
      <td className="whitespace-nowrap px-3 py-2.5 text-right text-ink-200">{bytes(file.size)}</td>
      <td className="whitespace-nowrap px-3 py-2.5 text-right text-ink-400">
        {file.estimated_size ? bytes(file.estimated_size) : "-"}
      </td>
      <td className="whitespace-nowrap px-3 py-2.5 text-right">
        {file.estimated_saving_bytes < 0 ? (
          <span className="text-warn-400">+{bytes(-file.estimated_saving_bytes)}
            <span className="mt-0.5 block text-xs">+{percent(-file.estimated_saving_pct)}</span>
          </span>
        ) : file.estimated_saving_bytes > 0 ? (
          <>
            <span className="font-medium text-save-400">
              -{bytes(file.estimated_saving_bytes)}
            </span>
            <span className="mt-0.5 block text-xs text-ink-500">
              {percent(file.estimated_saving_pct)}
            </span>
          </>
        ) : (
          <span className="text-ink-600">-</span>
        )}
      </td>
      <td className="whitespace-nowrap px-3 py-2.5">
        <StateBadge state={file.state} label={STATE_LABELS[file.state] ?? file.state} />
      </td>
      <td className="whitespace-nowrap px-3 py-2.5 text-right">
        <div className="flex justify-end gap-1">
          {canQueue && (
            <button
              onClick={onQueue}
              className="rounded-md p-1.5 text-ink-400 transition-colors hover:bg-brand-600/20 hover:text-brand-400"
              title="Zur Warteschlange hinzufügen"
              aria-label={`${file.name} zur Warteschlange hinzufügen`}
            >
              <Play className="size-3.5" aria-hidden="true" />
            </button>
          )}
          {ignore && (
            <button
              onClick={() => onIgnore(ignore.ignored)}
              className="rounded-md p-1.5 text-ink-400 transition-colors hover:bg-ink-700 hover:text-ink-200"
              title={ignore.label}
              aria-label={`${file.name}: ${ignore.label}`}
            >
              {ignore.ignored ? (
                <EyeOff className="size-3.5" aria-hidden="true" />
              ) : (
                <Eye className="size-3.5" aria-hidden="true" />
              )}
            </button>
          )}
          <button
            onClick={onOpen}
            className="rounded-md p-1.5 text-ink-400 transition-colors hover:bg-ink-700 hover:text-ink-200"
            title="Details"
            aria-label={`Details zu ${file.name}`}
          >
            <SlidersHorizontal className="size-3.5" aria-hidden="true" />
          </button>
        </div>
      </td>
    </tr>
  );
}

/* -------------------------------------------------------------------------- */
/* Detail modal                                                               */
/* -------------------------------------------------------------------------- */

function FileDetail({ fileId, onClose }: { fileId: number | null; onClose: () => void }) {
  const { push } = useToast();
  const queryClient = useQueryClient();
  const [analysisDepth, setAnalysisDepth] = useState("sample");

  const { data: file, isLoading, isError, error, refetch } = useQuery({
    queryKey: ["files", "detail", fileId],
    queryFn: ({ signal }) => endpoints.file(fileId!, { signal }),
    enabled: fileId !== null,
  });

  // Results of actions taken in this dialog.  Only POST /analyze returns the
  // reasoning (GET /files/{id} does not), so it is kept here.  Both are tagged
  // with their file so a late answer never shows up on another file.
  const [analysis, setAnalysis] = useState<{ fileId: number; result: AnalysisResult } | null>(null);
  const [dryState, setDryState] = useState<{ fileId: number; result: DryRunResult } | null>(null);

  useEffect(() => {
    setAnalysis(null);
    setDryState(null);
  }, [fileId]);

  const analyze = useMutation({
    mutationFn: (id: number) => endpoints.analyzeFile(id, analysisDepth),
    onSuccess: (result, id) => {
      if (result.analysis) setAnalysis({ fileId: id, result: result.analysis });
      push(
        result.analysis?.decision === "convert"
          ? "Analyse fertig – lohnt sich."
          : "Analyse fertig – lohnt sich nicht.",
        result.analysis?.decision === "convert" ? "success" : "info",
      );
      queryClient.invalidateQueries({ queryKey: ["files"] });
    },
    onError: (e: Error) => push(e.message, "error"),
  });

  const dryRun = useMutation({
    mutationFn: (id: number) => endpoints.dryRun(id, 15),
    onSuccess: (result, id) => {
      setDryState({ fileId: id, result });
      push(
        result.ok
          ? "Trockenlauf erfolgreich – der Plan funktioniert auf dieser Datei."
          : `Trockenlauf fehlgeschlagen: ${result.error_line}`,
        result.ok ? "success" : "error",
      );
    },
    onError: (e: Error) => push(e.message, "error"),
  });

  const enqueue = useMutation({
    mutationFn: (force: boolean) => endpoints.enqueue({ file_ids: [fileId!], force }),
    onSuccess: (result) => {
      push(result.message, result.added ? "success" : "info");
      queryClient.invalidateQueries({ queryKey: ["files"] });
      queryClient.invalidateQueries({ queryKey: ["jobs"] });
      onClose();
    },
    onError: (e: Error) => push(e.message, "error"),
  });

  const plan = file?.plan;
  const conf = file ? confidenceLabel(file.confidence) : null;
  const freshAnalysis = analysis && analysis.fileId === fileId ? analysis.result : file?.analysis;
  const dry = dryState && dryState.fileId === fileId ? dryState.result : null;
  // Converting a finished file would re-encode the AV1 result; queued or
  // running files are already on their way.
  const alreadyHandled =
    file?.state === "done" || file?.state === "encoding" || file?.state === "queued";

  return (
    <Modal
      open={fileId !== null}
      onClose={onClose}
      wide
      title={file?.name ?? "Datei"}
      subtitle={file?.folder}
      footer={
        <>
          <div className="mr-auto w-40">
            <Select
              value={analysisDepth}
              onChange={setAnalysisDepth}
              ariaLabel="Analysetiefe"
              options={[
                { value: "quick", label: "Schnell (Metadaten)" },
                { value: "sample", label: "Testkodierung" },
                { value: "vmaf", label: "Mit VMAF-Suche" },
              ]}
            />
          </div>
          <button
            className="btn-ghost"
            onClick={() => fileId !== null && analyze.mutate(fileId)}
            disabled={analyze.isPending}
          >
            {analyze.isPending ? <Spinner className="size-4" /> : <Microscope className="size-4" aria-hidden="true" />}
            Neu analysieren
          </button>
          <button
            className="btn-ghost"
            onClick={() => fileId !== null && dryRun.mutate(fileId)}
            disabled={dryRun.isPending || !plan}
            title="Den geplanten Befehl 15 Sekunden lang wirklich ausführen"
          >
            {dryRun.isPending ? (
              <Spinner className="size-4" />
            ) : (
              <TerminalSquare className="size-4" aria-hidden="true" />
            )}
            Trockenlauf
          </button>
          {file && FORCEABLE_STATES.has(file.state) ? (
            <button
              className="btn-primary"
              onClick={() => enqueue.mutate(true)}
              disabled={enqueue.isPending}
              title="Ausschluss und Ersparnisregeln übergehen – auch größere Ergebnisse übernehmen"
            >
              <Zap className="size-4" aria-hidden="true" />
              Trotzdem konvertieren
            </button>
          ) : (
            <button
              className="btn-primary"
              onClick={() => enqueue.mutate(false)}
              disabled={enqueue.isPending || !plan || alreadyHandled}
              title={
                file?.state === "done"
                  ? "Bereits nach AV1 konvertiert"
                  : alreadyHandled
                    ? "Steht schon in der Warteschlange"
                    : undefined
              }
            >
              <Play className="size-4" aria-hidden="true" />
              Konvertieren
            </button>
          )}
        </>
      }
    >
      {isError && !file ? (
        <ErrorState compact error={error} onRetry={() => refetch()} title="Datei konnte nicht geladen werden" />
      ) : isLoading || !file ? (
        <div className="space-y-3">
          <Skeleton className="h-20" />
          <Skeleton className="h-32" />
        </div>
      ) : (
        <div className="space-y-5">
          {/* --- verdict --- */}
          <div
            className={cn(
              "rounded-lg border p-4",
              file.estimated_saving_bytes > 0
                ? "border-save-500/30 bg-save-500/8"
                : "border-ink-700 bg-ink-850/60",
            )}
          >
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <p className="text-sm leading-relaxed text-ink-100">{file.decision_reason || "Noch nicht analysiert."}</p>
              {conf && (
                <span className={cn("shrink-0 text-xs font-medium", conf.className)}>
                  Treffsicherheit: {conf.label}
                </span>
              )}
            </div>
            {file.analyzed_at && (
              <p className="mt-2 text-[11px] text-ink-500">
                Analysiert {relativeTime(file.analyzed_at)}
                {file.analysis_depth && ` · Tiefe: ${DEPTH_LABELS[file.analysis_depth] ?? file.analysis_depth}`}
              </p>
            )}
          </div>

          {file.advisor_note && (
            <Callout tone="info">
              <span className="mb-1 block text-xs font-medium uppercase tracking-wide text-info-400">
                KI-Berater
              </span>
              {file.advisor_note}
            </Callout>
          )}

          {file.error && <Callout tone="danger">{file.error}</Callout>}

          {file.measured_vmaf != null && (
            <p className="text-sm text-ink-300">
              Ergebnisprüfung: {qualityLabel({ ...file, vmaf: file.measured_vmaf })}
            </p>
          )}

          {/* --- source vs target --- */}
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="rounded-lg border border-ink-700/70 bg-ink-850/40 p-4">
              <h4 className="mb-3 text-xs font-semibold uppercase tracking-wide text-ink-400">
                Quelle
              </h4>
              <dl className="space-y-1.5 text-sm">
                <Row label="Codec" value={file.video_codec.toUpperCase()} />
                <Row
                  label="Auflösung"
                  value={`${file.width}×${file.height} (${resolutionLabel(file.width, file.height)})`}
                />
                <Row label="Bildrate" value={`${number(file.fps, 3)} fps`} />
                <Row label="Bitrate" value={bitrate(file.video_bitrate)} />
                <Row
                  label="Farbtiefe"
                  value={`${file.bit_depth} Bit${file.is_hdr ? ` · ${hdrLabel(file.hdr_format)}` : ""}`}
                />
                <Row label="Laufzeit" value={duration(file.duration)} />
                <Row label="Größe" value={bytes(file.size)} />
              </dl>
            </div>

            <div className="rounded-lg border border-ink-700/70 bg-ink-850/40 p-4">
              <h4 className="mb-3 text-xs font-semibold uppercase tracking-wide text-ink-400">
                Geplante Konvertierung
              </h4>
              {plan ? (
                <dl className="space-y-1.5 text-sm">
                  <Row label="Encoder" value={plan.encoder} />
                  <Row label="Qualität" value={`CRF ${plan.crf}${plan.encoder === "libsvtav1" ? ` · Preset ${plan.preset}` : ""}`} />
                  <Row label="Pixelformat" value={plan.pix_fmt} />
                  {plan.film_grain > 0 && <Row label="Filmkorn-Synthese" value={`Stufe ${plan.film_grain}`} />}
                  {plan.target_height > 0 && <Row label="Skalierung" value={`auf ${plan.target_height}p`} />}
                  <Row label="Container" value={plan.container.toUpperCase()} />
                  <Row
                    label="Erwartete Größe"
                    value={bytes(file.estimated_size)}
                    valueClass="text-save-400"
                  />
                </dl>
              ) : (
                <p className="text-sm text-ink-400">Noch kein Plan – Datei zuerst analysieren.</p>
              )}
            </div>
          </div>

          {/* --- streams --- */}
          {(file.audio_streams?.length ?? 0) + (file.subtitle_streams?.length ?? 0) > 0 && (
            <div className="rounded-lg border border-ink-700/70 bg-ink-850/40 p-4">
              <h4 className="mb-3 text-xs font-semibold uppercase tracking-wide text-ink-400">
                Spuren
              </h4>
              <div className="space-y-2">
                {file.audio_streams?.map((stream) => {
                  const action = plan?.audio.find((a) => a.index === stream.index);
                  return (
                    <div
                      key={`a${stream.index}`}
                      className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs"
                    >
                      <span className="w-20 shrink-0 text-ink-500">Audio</span>
                      <span className="text-ink-200">
                        {stream.codec.toUpperCase()} · {stream.channel_layout || `${stream.channels}ch`} ·{" "}
                        {stream.language}
                      </span>
                      {action && (
                        <span
                          className={cn(
                            "chip ml-auto",
                            action.action === "drop"
                              ? "bg-danger-500/12 text-danger-400"
                              : action.action === "opus"
                                ? "bg-brand-500/12 text-brand-400"
                                : "bg-ink-700/60 text-ink-300",
                          )}
                          title={action.reason}
                        >
                          {action.action === "drop"
                            ? "wird entfernt"
                            : action.action === "opus"
                              ? `Opus ${Math.round(action.bitrate / 1000)}k`
                              : "kopieren"}
                        </span>
                      )}
                    </div>
                  );
                })}
                {file.subtitle_streams?.map((stream) => {
                  const action = plan?.subtitles.find((s) => s.index === stream.index);
                  return (
                    <div
                      key={`s${stream.index}`}
                      className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs"
                    >
                      <span className="w-20 shrink-0 text-ink-500">Untertitel</span>
                      <span className="text-ink-200">
                        {stream.codec} · {stream.language}
                        {stream.forced && " · erzwungen"}
                      </span>
                      {action && (
                        <span
                          className={cn(
                            "chip ml-auto",
                            action.action === "drop"
                              ? "bg-danger-500/12 text-danger-400"
                              : "bg-ink-700/60 text-ink-300",
                          )}
                        >
                          {action.action === "drop" ? "wird entfernt" : "kopieren"}
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* --- reasoning from a fresh analysis --- */}
          {freshAnalysis?.reasons?.length ? (
            <div className="rounded-lg border border-ink-700/70 bg-ink-850/40 p-4">
              <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-ink-400">
                Wie Optimizarr zu dieser Einschätzung kommt
              </h4>
              <ul className="space-y-1.5 text-sm text-ink-300">
                {freshAnalysis.reasons.map((reason, i) => (
                  <li key={i} className="flex gap-2">
                    <span className="mt-1.5 size-1 shrink-0 rounded-full bg-ink-500" />
                    <span className="leading-relaxed">{reason}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : plan?.notes?.length ? (
            <div className="rounded-lg border border-ink-700/70 bg-ink-850/40 p-4">
              <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-ink-400">
                Hinweise zum Plan
              </h4>
              <ul className="space-y-1.5 text-sm text-ink-300">
                {plan.notes.map((note, i) => (
                  <li key={i} className="flex gap-2">
                    <span className="mt-1.5 size-1 shrink-0 rounded-full bg-ink-500" />
                    <span className="leading-relaxed">{note}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {dry && (
            <div
              className={cn(
                "rounded-lg border p-4",
                dry.ok ? "border-save-500/30 bg-save-500/8" : "border-danger-500/30 bg-danger-500/8",
              )}
            >
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h4 className="text-xs font-semibold uppercase tracking-wide text-ink-400">
                  Trockenlauf
                </h4>
                <span className="text-xs text-ink-500">
                  {dry.encoder}
                  {dry.hw_decode ? " + GPU-Dekodierung" : ""} · {dry.pix_fmt} · {dry.seconds}s
                </span>
              </div>
              <p
                className={cn(
                  "mt-2 text-sm leading-relaxed",
                  dry.ok ? "text-save-400" : "text-danger-400",
                )}
              >
                {dry.ok
                  ? "Der geplante Befehl läuft auf dieser Datei durch."
                  : dry.error_line}
              </p>
              {!dry.ok && dry.video_at_fault === false && (
                <p className="mt-1 text-xs text-warn-400">
                  Der Fehler kommt nicht vom Video-Encoder – ein Umweg über die CPU würde
                  genauso enden.
                </p>
              )}
              <details className="mt-3">
                <summary className="cursor-pointer text-xs text-ink-400">
                  Vollständige ffmpeg-Ausgabe und Befehl
                </summary>
                <pre className="mt-2 max-h-72 overflow-auto rounded border border-ink-700/70 bg-ink-950/70 p-2 font-mono text-[10px] leading-relaxed text-ink-300">
                  {`${dry.command}\n\n${dry.output}`}
                </pre>
              </details>
            </div>
          )}

          <p className="break-all font-mono text-[11px] text-ink-600">{file.path}</p>
        </div>
      )}
    </Modal>
  );
}

const DEPTH_LABELS: Record<string, string> = {
  quick: "Schnellschätzung",
  sample: "Testkodierung",
  vmaf: "Testkodierung + VMAF",
};

function Row({
  label,
  value,
  valueClass,
}: {
  label: string;
  value: string;
  valueClass?: string;
}) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className="text-ink-500">{label}</dt>
      <dd className={cn("text-right font-medium text-ink-200", valueClass)}>{value}</dd>
    </div>
  );
}
