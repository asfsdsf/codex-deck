/** Numeric samples only. No API paths, prompts or session identifiers. */
export const metricTitles = {
  load: "Page load",
  paint: "First contentful paint",
  conversation: "Open conversation",
  render: "Render messages",
  remote: "Remote request",
  sync: "Remote conversation sync",
  longTask: "Long main thread task",
  heap: "JavaScript heap",
};
export type Metric = keyof typeof metricTitles;
const CAPACITY = 120;

export class PerformanceSamples {
  private samples = new Map<Metric, number[]>();
  private errors = 0;
  paused = false;

  add(metric: Metric, value: number) {
    if (this.paused || !Number.isFinite(value) || value < 0) return;
    const points = this.samples.get(metric) ?? [];
    points.push(value);
    if (points.length > CAPACITY) points.shift();
    this.samples.set(metric, points);
  }
  failure() {
    if (!this.paused) this.errors++;
  }
  reset() {
    this.samples.clear();
    this.errors = 0;
  }
  snapshot() {
    const metrics = (Object.keys(metricTitles) as Metric[]).flatMap(
      (metric) => {
        const values = this.samples.get(metric);
        if (!values?.length) return [];
        const sorted = [...values].sort((a, b) => a - b);
        const percentile = (p: number) =>
          sorted[Math.ceil(p * sorted.length) - 1];
        return [
          {
            metric,
            count: values.length,
            latest: values[values.length - 1],
            median: percentile(0.5),
            p95: percentile(0.95),
          },
        ];
      },
    );
    return { metrics, errors: this.errors, paused: this.paused };
  }
}

// The session list is available before optional plugins finish loading.
// Buffer the first timings so a quick initial conversation is still measured.
let startup: PerformanceSamples | undefined =
  typeof window === "undefined" ? undefined : new PerformanceSamples();
let active = startup;
/** Drop early timings if Performance was disabled or failed to load. */
export function finishPerformanceStartup() {
  if (active === startup) active = undefined;
  startup = undefined;
}

export function takeStartupSamples() {
  const samples = startup ?? new PerformanceSamples();
  startup = undefined;
  return samples;
}

/** Sample the initial load and live Performance plugin, never a disposed instance. */
export function recordPerformance(metric: Metric, value: number) {
  active?.add(metric, value);
}
export function recordRemoteFailure() {
  active?.failure();
}

export function monitorPerformance(samples: PerformanceSamples) {
  if (typeof window === "undefined" || typeof performance === "undefined")
    return;
  active = samples;
  const navigation = () => {
    const entry = performance.getEntriesByType("navigation")[0] as
      | PerformanceNavigationTiming
      | undefined;
    if (entry?.loadEventEnd) samples.add("load", entry.loadEventEnd);
    const paint = performance.getEntriesByName("first-contentful-paint")[0];
    if (paint) samples.add("paint", paint.startTime);
  };
  let loadTimer: number | undefined;
  const onLoad = () => {
    loadTimer = window.setTimeout(navigation, 0);
  };
  if (document.readyState === "complete") onLoad();
  else window.addEventListener("load", onLoad, { once: true });
  let observer: PerformanceObserver | undefined;
  if (
    typeof PerformanceObserver !== "undefined" &&
    PerformanceObserver.supportedEntryTypes?.includes("longtask")
  ) {
    observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries())
        samples.add("longTask", entry.duration);
    });
    observer.observe({ type: "longtask", buffered: true });
  }
  const memory = () => {
    if (document.visibilityState !== "visible" || samples.paused) return;
    const info = (
      performance as Performance & { memory?: { usedJSHeapSize: number } }
    ).memory;
    if (info) samples.add("heap", info.usedJSHeapSize / 1048576);
  };
  memory();
  const timer = window.setInterval(memory, 10_000);
  return () => {
    if (active === samples) active = undefined;
    observer?.disconnect();
    window.removeEventListener("load", onLoad);
    window.clearTimeout(loadTimer);
    window.clearInterval(timer);
  };
}
