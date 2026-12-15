import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { endpoints, type JobListResponse } from "../lib/api";
import { fileDelta, savingLabel } from "../lib/format";
import { MigrationPanel } from "./MigrationPanel";
import Queue from "./Queue";

it("shows source coverage separately from free disk space", async () => {
  const empty = { count: 0, size: 0, pending: 0, active: 0 };
  vi.spyOn(endpoints, "migration").mockResolvedValue({
    groups: { av1: { ...empty, count: 2 }, h264: { ...empty, count: 1 }, hevc: empty,
      other: empty, unknown: { ...empty, count: 1 } },
    disks: [{ path: "/media", free: 500 }],
  });
  render(<QueryClientProvider client={new QueryClient()}><MigrationPanel /></QueryClientProvider>);
  expect(await screen.findByText(/50,0 % AV1 · 1 Datei mit anderem Codec · 1 ungeprüft/)).toBeTruthy();
  expect(screen.getByText("/media · 500 B frei")).toBeTruthy();
});

it("reports growth as a negative saving and positive file delta", () => {
  expect(savingLabel(-512)).toBe("−512 B");
  expect(fileDelta(-512)).toBe("+512 B");
  expect(fileDelta(512)).toBe("−512 B");
});

it("shows stream holds and total duration and invokes server sorting", async () => {
  const result: JobListResponse = {
    counts: { queued: 2 }, items: [],
    worker: { running_jobs: [], paused: false, schedule_ok: true, max_concurrent: 1, blocked_kind: "stream", blocked_reason: "Plex transkodiert Video." },
    forecast: { seconds: 600, queued: 2, samples: 3, saving: -512, unpriced: 0 },
  };
  vi.spyOn(endpoints, "jobs").mockResolvedValue(result);
  const optimize = vi.spyOn(endpoints, "optimizeQueue").mockResolvedValue({ queued: 2 });
  render(<QueryClientProvider client={new QueryClient()}><Queue /></QueryClientProvider>);
  expect(await screen.findByText("Plex transkodiert Video.")).toBeTruthy();
  expect(screen.getByText(/10 Min reine Laufzeit/)).toBeTruthy();
  await userEvent.click(screen.getByRole("button", { name: /pro Stunde sortieren/ }));
  expect(optimize).toHaveBeenCalledTimes(1);
});
