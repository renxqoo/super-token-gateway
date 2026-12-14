import { expect, test, vi } from 'vitest';
import {
  buildExportFilename,
  buildReconciliationCsv,
  downloadCsvFile,
  sanitizeCsvCell,
} from '../csv-export';

test('sanitizes Excel formula injection prefixes including leading whitespace and quotes special characters', () => {
  expect(sanitizeCsvCell('=SUM(A1:A2)')).toBe("'=SUM(A1:A2)");
  expect(sanitizeCsvCell('  =SUM(A1:A2)')).toBe("'  =SUM(A1:A2)");
  expect(sanitizeCsvCell('\n=SUM(A1:A2)')).toBe('"\'\n=SUM(A1:A2)"');
  expect(sanitizeCsvCell('+cmd|calc')).toBe("'+cmd|calc");
  expect(sanitizeCsvCell('-12.34')).toBe("'-12.34");
  expect(sanitizeCsvCell('@evil')).toBe("'@evil");
  expect(sanitizeCsvCell('hello, "world"')).toBe('"hello, ""world"""');
  expect(sanitizeCsvCell(null)).toBe('');
  expect(sanitizeCsvCell(void 0)).toBe('');
  expect(sanitizeCsvCell(42)).toBe('42');
});

test('builds UTF-8 BOM reconciliation CSV with CRLF line endings', () => {
  const csv = buildReconciliationCsv(
    ['model', 'tokens', 'charge_credits'],
    [
      ['claude-sonnet-4', 12400, '0.0842'],
      ['=malicious', 0, '0.0000'],
    ],
  );
  expect(csv).toBe(
    "\ufeffmodel,tokens,charge_credits\r\nclaude-sonnet-4,12400,0.0842\r\n'=malicious,0,0.0000\r\n",
  );
});

test('builds descriptive filesystem-safe export filenames', () => {
  expect(
    buildExportFilename({
      scope: 'Team: Acme Corp!',
      report: 'by-member',
      from: '2026-11-01T00:00:00Z',
      to: '2026-11-23T23:59:59Z',
      timeZone: 'utc',
    }),
  ).toBe('oneaster_team-acme-corp_by-member_20261101-20261123_utc.csv');
  expect(
    buildExportFilename({
      scope: '---',
      report: 'logs',
      from: 'invalid',
      to: '2026-11-23T00:00:00Z',
      timeZone: 'local',
    }),
  ).toBe('oneaster_workspace_logs_unknown-20261123_local.csv');
});

test('downloads CSV file and releases object URL even when click throws', () => {
  const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:csv-test');
  const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    expect(this.download).toBe('statement.csv');
    expect(this.isConnected).toBe(true);
  });
  downloadCsvFile('\ufeffa\r\n1\r\n', 'statement.csv');
  expect(create).toHaveBeenCalledOnce();
  expect(click).toHaveBeenCalledOnce();
  expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:csv-test');
  expect(document.querySelector('a[download]')).toBeNull();

  click.mockImplementationOnce(() => {
    throw new Error('blocked');
  });
  expect(() => downloadCsvFile('\ufeffa\r\n', 'statement.csv')).toThrow('blocked');
  expect(revoke).toHaveBeenCalledTimes(2);
  expect(document.querySelector('a[download]')).toBeNull();
});
