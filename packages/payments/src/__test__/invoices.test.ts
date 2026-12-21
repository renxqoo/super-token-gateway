import { describe, expect, test } from "bun:test";
import { formatCsvDocument, sanitizeCsvCell } from "../index.ts";

describe("Safe RFC-4180 CSV serialization and formula-injection neutralization", () => {
  test("neutralizes every dangerous spreadsheet formula prefix (=, +, -, @, tab, CR)", () => {
    expect(sanitizeCsvCell("=SUM(A1:A10)")).toBe("'=SUM(A1:A10)");
    expect(sanitizeCsvCell("+1+1")).toBe("'+1+1");
    expect(sanitizeCsvCell("-100+CMD")).toBe("'-100+CMD");
    expect(sanitizeCsvCell("@IMPORTXML()")).toBe("'@IMPORTXML()");
    expect(sanitizeCsvCell("\t=1+1")).toBe("'\t=1+1");
    expect(sanitizeCsvCell("\r=1+1")).toBe(`"'\r=1+1"`);
    expect(sanitizeCsvCell(" =SUM(1,2)")).toBe(`"' =SUM(1,2)"`);
    expect(sanitizeCsvCell(" =SUM(A1:A2)")).toBe("' =SUM(A1:A2)");
    expect(sanitizeCsvCell("  +CMD")).toBe("'  +CMD");
    expect(sanitizeCsvCell("\n=1+1")).toBe(`"'\n=1+1"`);
    expect(sanitizeCsvCell("\x00-1")).toBe("'\x00-1");
    expect(sanitizeCsvCell('=HYPERLINK("http://evil","click")')).toBe(
      `"'=HYPERLINK(""http://evil"",""click"")"`,
    );
  });

  test("quotes RFC-4180 special characters and formats complete CRLF documents", () => {
    expect(sanitizeCsvCell(null)).toBe("");
    expect(sanitizeCsvCell(undefined)).toBe("");
    expect(sanitizeCsvCell(42n)).toBe("42");
    expect(sanitizeCsvCell('Acme, "Global"\nInc.')).toBe('"Acme, ""Global""\nInc."');

    const doc = formatCsvDocument(
      ["invoice_number", "legal_name", "amount_cents"],
      [
        ["INV-202612-ABCDEF01", '=CMD|" /C calc"!A0', 2500],
        ["INV-202612-ABCDEF02", 'Normal, "Corp"', 1000],
      ],
    );
    expect(doc).toBe(
      `invoice_number,legal_name,amount_cents\r\nINV-202612-ABCDEF01,"'=CMD|"" /C calc""!A0",2500\r\nINV-202612-ABCDEF02,"Normal, ""Corp""",1000\r\n`,
    );
  });
});
