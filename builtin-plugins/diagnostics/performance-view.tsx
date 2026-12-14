import { useEffect, useState } from "react";
import { metricTitles, type PerformanceSamples } from "./performance";

export default function PerformanceView({
  samples,
  active,
}: {
  samples: PerformanceSamples;
  active: boolean;
}) {
  const [snapshot, setSnapshot] = useState(() => samples.snapshot());
  useEffect(() => {
    if (!active || snapshot.paused) return;
    const update = () => setSnapshot(samples.snapshot());
    update();
    const timer = window.setInterval(update, 1500);
    return () => window.clearInterval(timer);
  }, [samples, snapshot.paused, active]);
  const button =
    "rounded-md border border-zinc-700 px-3 py-1.5 text-xs font-medium hover:bg-zinc-800";
  return (
    <div className="space-y-4 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="mr-auto flex items-center gap-2 text-xs text-zinc-400">
          <span
            className={
              "size-2 rounded-full " +
              (snapshot.paused ? "bg-zinc-500" : "bg-emerald-400")
            }
          />
          {snapshot.paused ? "Paused" : "Recording in this tab"}
        </span>
        <button
          className={button}
          onClick={() => {
            samples.paused = !samples.paused;
            setSnapshot(samples.snapshot());
          }}
        >
          {snapshot.paused ? "Resume" : "Pause"}
        </button>
        <button
          className={button}
          onClick={() => {
            samples.reset();
            setSnapshot(samples.snapshot());
          }}
        >
          Clear samples
        </button>
      </div>
      <div className="overflow-x-auto rounded-xl border border-zinc-800">
        <table className="w-full text-right text-xs tabular-nums max-sm:[&_td]:px-1 max-sm:[&_th]:px-1">
          <thead className="bg-zinc-900/60 text-zinc-400">
            <tr>
              <th className="p-2 text-left font-medium">Metric</th>
              {["Latest", "Median", "P95"].map((title) => (
                <th key={title} className="p-2 font-medium">
                  {title}
                </th>
              ))}
              <th className="hidden p-2 font-medium sm:table-cell">Samples</th>
            </tr>
          </thead>
          <tbody>
            {snapshot.metrics.map(({ metric, count, latest, median, p95 }) => {
              const format = (n: number) =>
                n.toFixed(1) + (metric === "heap" ? " MiB" : " ms");
              return (
                <tr className="border-t border-zinc-800" key={metric}>
                  <th className="p-2 text-left font-medium">
                    {metricTitles[metric]}
                    <span className="block text-[11px] font-normal text-zinc-400 sm:hidden">
                      {count} {count === 1 ? "sample" : "samples"}
                    </span>
                  </th>
                  {[latest, median, p95].map((value, i) => (
                    <td className="whitespace-nowrap p-2 text-zinc-300" key={i}>
                      {format(value)}
                    </td>
                  ))}
                  <td className="hidden p-2 text-zinc-400 sm:table-cell">
                    {count}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {!snapshot.metrics.length && (
          <p className="p-4 text-center text-xs text-zinc-400">
            No samples yet. Open a conversation to measure it.
          </p>
        )}
      </div>
      <p className="text-xs text-zinc-400">
        Remote request failures since reset · {snapshot.errors}
      </p>
      <div className="space-y-2 text-xs leading-5 text-zinc-400">
        <p>
          Each row uses up to 120 recent samples. P95 is the value at or below
          which 95% of samples fall.
        </p>
        <p>
          Opening a conversation includes the first request for messages.
          Rendering measures how long it takes to display messages after they
          arrive. Remote timings exclude intentional waits for events.
        </p>
        <p>
          Memory and long tasks appear when the browser reports them. Reloading
          clears samples.
        </p>
      </div>
    </div>
  );
}
