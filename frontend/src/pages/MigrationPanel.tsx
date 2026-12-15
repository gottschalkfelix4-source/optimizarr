import { useQuery } from "@tanstack/react-query";
import { ErrorState, Panel, ProgressBar, Skeleton } from "../components/ui";
import { endpoints } from "../lib/api";
import { bytes, number, percent } from "../lib/format";

const labels = { av1: "AV1", h264: "H.264", hevc: "HEVC", other: "Sonstige", unknown: "Unbekannt" };

export function MigrationPanel() {
  const { data, error, refetch } = useQuery({
    queryKey: ["stats", "migration"],
    queryFn: ({ signal }) => endpoints.migration({ signal }),
    refetchInterval: 30000,
  });
  if (!data) return error ? <ErrorState error={error} onRetry={() => refetch()} /> : <Skeleton className="h-40" />;
  const { groups, disks } = data;
  const total = Object.values(groups).reduce((sum, group) => sum + group.count, 0);
  const fraction = total ? groups.av1.count / total : 0;
  const remaining = total - groups.av1.count - groups.unknown.count;
  return (
    <Panel title="AV1-Migration" subtitle={total
      ? `${percent(fraction * 100, 1)} AV1 · ${number(remaining)} ${remaining === 1 ? "Datei" : "Dateien"} mit anderem Codec · ${number(groups.unknown.count)} ungeprüft`
      : "Noch keine Dateien erfasst"}>
      <ProgressBar value={fraction} tone="save" className="mb-4 h-2" />
      <div className="overflow-x-auto">
        <table className="w-full whitespace-nowrap text-right text-sm tabular-nums">
          <thead className="text-ink-400">
            <tr>{["Codec", "Dateien", "Größe", "Kandidaten", "Wartend / aktiv"].map(title =>
              <th key={title} className="py-2 pl-4 font-medium first:pl-0 first:text-left">{title}</th>)}</tr>
          </thead>
          <tbody>{(Object.keys(labels) as (keyof typeof labels)[]).map(key => {
            const row = groups[key];
            if (!row.count && (key === "other" || key === "unknown")) return null;
            return <tr key={key} className="border-t border-ink-800">
              <th className="py-2 text-left font-medium">{labels[key]}</th>
              <td>{number(row.count)}</td><td>{bytes(row.size)}</td>
              <td>{number(row.pending)}</td><td>{number(row.active)}</td>
            </tr>;
          })}</tbody>
        </table>
      </div>
      <p className="mt-3 text-xs text-ink-400">Gezählt werden vorhandene Quelldateien, auch ausgeschlossene. Eine zusätzliche AV1-Kopie ändert den Quellcodec nicht.</p>
      {disks.map(disk => <p key={disk.path} className="mt-2 break-all text-sm">
        {disk.path} · {disk.free === null ? "Freier Speicher unbekannt" : bytes(disk.free) + " frei"}
      </p>)}
    </Panel>
  );
}
