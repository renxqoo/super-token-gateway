export type CsvCellValue = string | number | bigint | boolean | null | undefined;

function startsWithFormulaTrigger(text: string): boolean {
  if (text.length === 0) return false;
  const first = text.charCodeAt(0);
  if (first === 9 || first === 10 || first === 13) return true;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    const char = text[index] ?? '';
    if (code <= 0x20 || /\s/.test(char)) continue;
    return char === '=' || char === '+' || char === '-' || char === '@';
  }
  return false;
}

export function sanitizeCsvCell(value: CsvCellValue): string {
  if (value === null || value === undefined) return '';
  const text = String(value);
  const safe = startsWithFormulaTrigger(text) ? `'${text}` : text;
  return /[",\n\r]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

export function buildReconciliationCsv(
  headers: readonly string[],
  rows: readonly (readonly CsvCellValue[])[],
): string {
  const lines = [headers, ...rows].map((row) => row.map(sanitizeCsvCell).join(','));
  return `\ufeff${lines.join('\r\n')}\r\n`;
}

function slugSegment(value: string) {
  const cleaned = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  return cleaned || 'workspace';
}

function pad2(value: number) {
  return String(value).padStart(2, '0');
}

function compactDate(iso: string, timeZone: 'utc' | 'local') {
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return 'unknown';
  const date = new Date(parsed);
  if (timeZone === 'utc') {
    return `${date.getUTCFullYear()}${pad2(date.getUTCMonth() + 1)}${pad2(date.getUTCDate())}`;
  }
  return `${date.getFullYear()}${pad2(date.getMonth() + 1)}${pad2(date.getDate())}`;
}

export function buildExportFilename(input: {
  scope: string;
  report: string;
  from: string;
  to: string;
  timeZone: 'utc' | 'local';
}): string {
  return `oneaster_${slugSegment(input.scope)}_${slugSegment(input.report)}_${compactDate(input.from, input.timeZone)}-${compactDate(input.to, input.timeZone)}_${input.timeZone}.csv`;
}

export function downloadCsvFile(csv: string, filename: string): void {
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  try {
    link.click();
  } finally {
    link.remove();
    URL.revokeObjectURL(url);
  }
}
