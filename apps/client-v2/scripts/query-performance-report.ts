import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

interface RequestMetric {
  path: string;
  action: boolean;
  durationMs: number | null;
}

interface Stage {
  name: string;
  readyMs: number;
  documentTtfbMs: number | null;
  documentLcpMs: number | null;
  scriptTransferBytes: number;
  scriptEncodedBodyBytes: number;
  scriptDecodedBodyBytes: number;
  initialDocumentScripts?: {
    encodedBodyBytes: number;
    transferBytes: number;
    declaredCount: number;
    observedCount: number;
  } | null;
  browserApplicationCount: number;
  browserServerActionCount: number;
  browserApiCount: number;
  requestCount: number;
  requests: RequestMetric[];
  clickTimes?: { atMs: number; amount: string }[];
}

interface Sample {
  commit: string;
  data: {
    cold: Stage;
    returning: Stage;
    sequence?: Stage;
    rapid?: Stage;
    stripeSnapshots?: Record<string, { metrics: Record<string, number> }>;
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isStage(value: unknown): value is Stage {
  return (
    isRecord(value) &&
    typeof value.name === 'string' &&
    typeof value.readyMs === 'number' &&
    Array.isArray(value.requests)
  );
}

function isSample(value: unknown): value is Sample {
  return (
    isRecord(value) &&
    typeof value.commit === 'string' &&
    isRecord(value.data) &&
    isStage(value.data.cold) &&
    isStage(value.data.returning)
  );
}

function readSample(file: string) {
  const report: unknown = JSON.parse(readFileSync(resolve(directory, file), 'utf8'));
  if (!isSample(report)) throw new Error(`Invalid performance report: ${file}`);
  return { file, report };
}

function distribution(values: number[]) {
  const sorted = values.toSorted((left, right) => left - right);
  const percentile = (part: number) => sorted[Math.max(0, Math.ceil(part * sorted.length) - 1)];
  return {
    n: sorted.length,
    min: sorted[0] ?? null,
    p50: percentile(0.5) ?? null,
    p95: percentile(0.95) ?? null,
    max: sorted.at(-1) ?? null,
  };
}

const directory = resolve(process.argv[2] ?? 'output/query-performance/baseline');
const samples = readdirSync(directory)
  .filter((file) => /^(?:home|models|wallet)-(?:[1-9]|1[0-9]|20)\.json$/.test(file))
  .map(readSample);
if (samples.length !== 60)
  throw new Error('Expected twenty complete samples for each of three scenarios');
const stages = new Map<string, Stage[]>();
for (const { report } of samples)
  for (const key of ['cold', 'returning', 'sequence', 'rapid'] as const) {
    const value = report.data[key];
    if (value) stages.set(value.name, [...(stages.get(value.name) ?? []), value]);
  }
const measurements = [...stages.entries()].map(([name, items]) => {
  const numberValues = (key: keyof Stage) =>
    items.flatMap((item) => (typeof item[key] === 'number' ? [item[key]] : []));
  const requests = items.flatMap((item) => item.requests);
  const applicationRequests = requests.filter(
    (request) => request.action || request.path.startsWith('/api/'),
  );
  const ready = distribution(numberValues('readyMs'));
  const spread = ready.max !== null && ready.min !== null ? ready.max - ready.min : null;
  return {
    name,
    readyMs: ready,
    ...comparisonMetrics(ready, spread),
    readyAfterLastClickMs: distribution(
      items.flatMap((item) => {
        const last = item.clickTimes?.at(-1);
        return last ? [item.readyMs - last.atMs] : [];
      }),
    ),
    ttfbMs: distribution(numberValues('documentTtfbMs')),
    lcpMs: distribution(numberValues('documentLcpMs')),
    scriptTransferBytes: distribution(numberValues('scriptTransferBytes')),
    scriptEncodedBodyBytes: distribution(numberValues('scriptEncodedBodyBytes')),
    scriptDecodedBodyBytes: distribution(numberValues('scriptDecodedBodyBytes')),
    ...initialScriptMetrics(items),
    browserApplicationCount: distribution(numberValues('browserApplicationCount')),
    browserServerActionCount: distribution(numberValues('browserServerActionCount')),
    browserApiCount: distribution(numberValues('browserApiCount')),
    requestCount: distribution(numberValues('requestCount')),
    allCompletedRequestLatencyMs: distribution(
      requests.flatMap((request) => (request.durationMs === null ? [] : [request.durationMs])),
    ),
    applicationCompletedRequestLatencyMs: distribution(
      applicationRequests.flatMap((request) =>
        request.durationMs === null ? [] : [request.durationMs],
      ),
    ),
    applicationRequestPaths: Object.fromEntries(
      [...new Set(applicationRequests.map((request) => request.path.split('?')[0]))].map((path) => [
        path,
        applicationRequests.filter((request) => request.path.split('?')[0] === path).length,
      ]),
    ),
  };
});
function comparisonMetrics(ready: ReturnType<typeof distribution>, spread: number | null) {
  return {
    baselineReadyComparisonToleranceMs:
      ready.p50 !== null && spread !== null ? Math.max(50, ready.p50 * 0.2, spread) : null,
    suggestedReadyP95ToleranceMs: ready.p95 === null ? null : Math.max(50, ready.p95 * 0.2),
    conservativeReadyP95ToleranceMs:
      ready.p95 === null || spread === null ? null : Math.max(50, ready.p95 * 0.2, spread),
    additionalPublicJsTransferBudgetBytes: 20 * 1024,
  };
}

function initialScriptMetrics(items: Stage[]) {
  return {
    initialHtmlScriptEncodedBodyBytes: distribution(
      items.flatMap((item) =>
        item.initialDocumentScripts ? [item.initialDocumentScripts.encodedBodyBytes] : [],
      ),
    ),
    initialHtmlScriptDeclaredCount: distribution(
      items.flatMap((item) =>
        item.initialDocumentScripts ? [item.initialDocumentScripts.declaredCount] : [],
      ),
    ),
    initialHtmlScriptObservedCount: distribution(
      items.flatMap((item) =>
        item.initialDocumentScripts ? [item.initialDocumentScripts.observedCount] : [],
      ),
    ),
  };
}
const wallet = samples.filter((sample) => sample.file.startsWith('wallet-'));
const stripeDeltas = ['afterCold', 'afterReturn', 'afterSequence', 'afterRapid'].map(
  (name, index) => {
    const previous = ['before', 'afterCold', 'afterReturn', 'afterSequence'][index];
    return {
      name,
      metrics: Object.fromEntries(
        ['infoCount', 'quoteCount', 'payCount', 'listCount'].map((metric) => [
          metric,
          distribution(
            wallet.map(({ report }) => {
              const snapshots = report.data.stripeSnapshots;
              if (!snapshots) throw new Error('Wallet fixture metrics missing');
              return snapshots[name].metrics[metric] - snapshots[previous].metrics[metric];
            }),
          ),
        ]),
      ),
    };
  },
);
const summary = {
  schemaVersion: 1,
  sampleFiles: samples.map(({ file }) => file),
  commits: [...new Set(samples.map(({ report }) => report.commit))],
  percentileMethod:
    'nearest rank; with twenty observations p95 is the nineteenth sorted observation',
  latencyComparison:
    'Ready median regression threshold is baseline median + max(50ms, baseline median * 20%, baseline observed max-min). Conservative p95 tolerance is max(50ms, baseline p95 * 20%, baseline observed max-min). Values inside these ranges are inconclusive; twenty local samples do not establish a production SLA. Public JS additional transfer budget is fixed at 20KiB before observing migration results.',
  transferComparison:
    'Use script transfer bytes for actual browser transfer and encoded/decoded bytes for resource weight. Warm cached resources can have zero transfer with nonzero body sizes. Initial HTML-declared same-origin script encoded bytes are reported separately; this approximation is not claimed equivalent to the historical 280KiB first-batch budget. Additional public JS transfer budget is 20480 bytes.',
  coreCounts:
    'Only Stripe info/quote/pay/list fixture counters are observable. Wallet/NOWPayments/CMS total reads are unknown. Browser application requests include Server Actions and /api reads, not SSR-to-Core work.',
  measurements,
  stripeDeltas,
};
writeFileSync(resolve(directory, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
function display(value: number | null) {
  return value === null ? '—' : value.toFixed(1);
}
const lines = [
  '# Local fixture production performance report',
  '',
  `Commit: ${summary.commits.join(', ')}. Samples: ${samples.length}.`,
  '',
  '| Stage | n | ready p50/p95 ms | TTFB p50 ms | LCP p50 ms | JS transfer p50 bytes | initial HTML JS encoded p50 bytes | browser app requests p50 | app request latency p50/p95 ms | ready tolerance ms |',
  '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  ...measurements.map(
    (metric) =>
      `| ${metric.name} | ${metric.readyMs.n} | ${display(metric.readyMs.p50)}/${display(metric.readyMs.p95)} | ${display(metric.ttfbMs.p50)} | ${display(metric.lcpMs.p50)} | ${display(metric.scriptTransferBytes.p50)} | ${display(metric.initialHtmlScriptEncodedBodyBytes.p50)} | ${display(metric.browserApplicationCount.p50)} | ${display(metric.applicationCompletedRequestLatencyMs.p50)}/${display(metric.applicationCompletedRequestLatencyMs.p95)} | ${display(metric.baselineReadyComparisonToleranceMs)} |`,
  ),
  '',
  summary.percentileMethod,
  '',
  summary.latencyComparison,
  '',
  summary.transferComparison,
  '',
  summary.coreCounts,
  '',
  '## Stripe fixture counter deltas',
  '',
  '| Stage | info p50 | quote p50 | pay p50 | list p50 |',
  '| --- | --- | --- | --- | --- |',
  ...stripeDeltas.map(
    (item) =>
      `| ${item.name} | ${item.metrics.infoCount.p50} | ${item.metrics.quoteCount.p50} | ${item.metrics.payCount.p50} | ${item.metrics.listCount.p50} |`,
  ),
  '',
];
writeFileSync(resolve(directory, 'summary.md'), lines.join('\n'));
process.stdout.write(`${lines.join('\n')}\n`);
