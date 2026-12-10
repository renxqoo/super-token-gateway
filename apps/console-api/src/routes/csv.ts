export type CsvPage<Row, Cursor> = { items: Row[]; next_cursor: Cursor | null };

export function csvCell(value: unknown): string {
  const text = value === null || value === undefined ? "" : String(value);
  const safe =
    typeof value === "string" && /^[\t\r\n ]*[=@+-]|^[\t\r\n]/.test(text)
      ? /^-?\d+(?:\.\d+)?$/.test(text)
        ? text
        : "'" + text
      : text;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

export async function streamCsv<Row, Cursor>(
  columns: string,
  cells: (item: Row) => unknown[],
  fetchPage: (cursor: Cursor | null) => Promise<CsvPage<Row, Cursor>>,
  signal: AbortSignal,
) {
  const first = await fetchPage(null);
  const encoder = new TextEncoder();
  let cursor: Cursor | null = null;
  let pending: CsvPage<Row, Cursor> | null = first;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      signal.throwIfAborted();
      const page = pending ?? (await fetchPage(cursor));
      const prefix = pending ? columns + "\n" : "";
      pending = null;
      signal.throwIfAborted();
      const rows = page.items.map((item) => cells(item).map(csvCell).join(",") + "\n").join("");
      controller.enqueue(encoder.encode(prefix + rows));
      cursor = page.next_cursor;
      if (!cursor) controller.close();
    },
  });
}
