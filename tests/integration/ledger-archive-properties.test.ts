import { expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { exportLedgerArchive, verifyLedgerArchive } from "@gateway/ledger";
import { withLedgerDb } from "./ledger-fixture.ts";

test("UTC monthly archive pagination preserves every charge and posting key across equal timestamps", () =>
  withLedgerDb(async (db) => {
    const directory = new URL(`../../.local/archive-pages-${crypto.randomUUID()}`, import.meta.url)
      .pathname;
    const periods = [
      ["2000-01", "2000-01-31T23:59:59.999999Z", 999],
      ["2000-02", "2000-02-29T23:59:59.999999Z", 1000],
      ["2000-03", "2000-03-31T23:59:59.999999Z", 1001],
      ["2000-04", "2000-04-01T04:01:02.314159Z", 2],
    ] as const;
    const expected = new Map<string, { charges: string[]; entries: string[] }>();
    try {
      for (const [month, timestamp, count] of periods) {
        const journal = crypto.randomUUID();
        const entity = crypto.randomUUID();
        const rows = await db<{ id: string }[]>`INSERT INTO public.billing_charges
          (id, request_id, billing_account_id, wallet_id, model, operation, currency, usage_digest,
           customer_atoms, funded_atoms, outcome, created_at)
          SELECT gen_random_uuid(), gen_random_uuid(), ${entity}::uuid, ${entity}::uuid,
            'archive', 'chat', 'USD', repeat('0',64), 0, 0, 'RELEASED', ${timestamp}::timestamptz
          FROM generate_series(1,${count}::int) RETURNING id`;
        await db`INSERT INTO public.ledger_entries
          (journal_id, ordinal, created_at, side, entity_id, reference, kind, currency, account, atoms)
          SELECT ${journal}::uuid, i, ${timestamp}::timestamptz, 'CUSTOMER', ${entity}::uuid,
            'page-fixture', 'ADJUST', 'USD', 'system:adjustment',
            CASE WHEN i + 1 = ${count}::int AND i % 2 = 0 THEN 0 WHEN i % 2 = 0 THEN 1 ELSE -1 END
          FROM generate_series(0,${count}::int-1) AS i`;
        expected.set(month, {
          charges: rows.map((row) => String(row.id)).sort(),
          entries: Array.from({ length: count }, (_, i) => `${journal}/${i}`),
        });
      }
      for (const [month, timestamp, count] of periods) {
        const manifestPath = await exportLedgerArchive(db, month, directory);
        const doc = await verifyLedgerArchive(manifestPath);
        for (const otherMonth of ["1999-12", "2000-05"]) {
          await Bun.write(manifestPath, JSON.stringify({ ...doc, month: otherMonth }));
          await expect(verifyLedgerArchive(manifestPath)).rejects.toThrow("archive month");
        }
        await Bun.write(manifestPath, JSON.stringify(doc));
        for (const file of doc.files) {
          expect(file.rows, month).toBe(count);
          const bytes = new Uint8Array(await Bun.file(`${directory}/${file.file}`).arrayBuffer());
          const lines = new TextDecoder().decode(Bun.gunzipSync(bytes)).trimEnd().split("\n");
          const instants = new Set(lines.map((line) => JSON.parse(line).createdAt));
          expect([...instants], month).toEqual([timestamp]);
          const keys = lines.map((line) => {
            const row = JSON.parse(line) as { id: string; journalId: string; ordinal: number };
            return file.kind === "charges" ? row.id : `${row.journalId}/${row.ordinal}`;
          });
          expect(keys, `${month} ${file.kind}`).toEqual(
            file.kind === "charges" ? expected.get(month)!.charges : expected.get(month)!.entries,
          );
        }
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }));

test("monthly verification rejects an omitted, duplicated, mixed or mislabeled class of ledger evidence", () =>
  withLedgerDb(async (db) => {
    const directory = new URL(`../../.local/archive-kinds-${crypto.randomUUID()}`, import.meta.url)
      .pathname;
    try {
      const path = await exportLedgerArchive(db, "2000-01", directory);
      const manifest = await verifyLedgerArchive(path);
      const charges = manifest.files.find((entry) => entry.kind === "charges")!;
      const entries = manifest.files.find((entry) => entry.kind === "entries")!;
      const other = await verifyLedgerArchive(await exportLedgerArchive(db, "2000-02", directory));
      const otherEntries = other.files.find((entry) => entry.kind === "entries")!;
      for (const files of [
        [charges, otherEntries],
        [],
        [charges],
        [entries],
        [charges, charges],
        [entries, entries],
        [
          { ...charges, kind: "entries" },
          { ...entries, kind: "charges" },
        ],
      ]) {
        await Bun.write(path, JSON.stringify({ ...manifest, files }));
        await expect(verifyLedgerArchive(path)).rejects.toThrow("Archive evidence");
      }
      await Bun.write(path, JSON.stringify({ ...manifest, files: [entries, charges] }));
      expect((await verifyLedgerArchive(path)).files).toEqual([entries, charges]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }));

test("UTC month verification is independent of offset spelling, NDJSON chunk boundaries and property naming", () =>
  withLedgerDb(async (db) => {
    const directory = new URL(
      `../../.local/archive-instants-${crypto.randomUUID()}`,
      import.meta.url,
    ).pathname;
    try {
      const path = await exportLedgerArchive(db, "2000-02", directory);
      const original = await verifyLedgerArchive(path);
      for (const invalidMonth of ["2000-00", "2000-13", "2000-2", null]) {
        await Bun.write(path, JSON.stringify({ ...original, month: invalidMonth }));
        await expect(verifyLedgerArchive(path)).rejects.toThrow("Invalid archive month");
      }
      const charges = original.files.find((entry) => entry.kind === "charges")!;
      for (const field of ["createdAt", "created_at"]) {
        for (const [value, belongs] of [
          ["2000-03-01T00:30:00+01:00", true],
          ["2000-01-31T23:30:00-01:00", true],
          ["2000-02-01T00:30:00+01:00", false],
          ["2000-02-29T23:30:00-01:00", false],
          ["missing", false],
          [undefined, false],
        ] as const) {
          const first = JSON.stringify({
            [field]: "2000-02-09T00:00:00Z",
            note: "界".repeat(92_000),
          });
          const last = JSON.stringify({ [field]: value });
          const bytes = Bun.gzipSync(new TextEncoder().encode(first + "\n" + last));
          await Bun.write(directory + "/" + charges.file, bytes);
          const sha256 = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
          const manifest = {
            ...original,
            files: original.files.map((f) =>
              f.kind === "charges" ? { ...f, sha256, rows: 2 } : f,
            ),
          };
          await Bun.write(path, JSON.stringify(manifest));
          if (belongs) expect((await verifyLedgerArchive(path)).month).toBe("2000-02");
          else await expect(verifyLedgerArchive(path)).rejects.toThrow("outside archive month");
        }
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }));
