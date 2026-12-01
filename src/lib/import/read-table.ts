import "server-only";
import type ExcelJS from "exceljs";
import { parseDelimited } from "@/lib/import/smart";

const MAX_ROWS = 20000;
const MAX_BYTES = 12 * 1024 * 1024;

export type Table = { headers: string[]; rows: string[][] };

/** One spreadsheet cell to plain text (handles Excel dates, formulas, rich text, links). */
export const cellText = (v: ExcelJS.CellValue): string => {
  if (v == null) return "";
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === "object") {
    const o = v as unknown as Record<string, unknown>;
    if ("result" in o) return cellText(o.result as ExcelJS.CellValue);
    if ("richText" in o && Array.isArray(o.richText)) return (o.richText as { text: string }[]).map((t) => t.text).join("");
    if ("text" in o) return String(o.text ?? "");
    if ("hyperlink" in o) return String(o.text ?? o.hyperlink ?? "");
    return "";
  }
  return String(v).trim();
};

/** Read a .xlsx or delimited (.csv/.tsv/.txt) file into headers + rows. Skips a title line above the real headings. */
export async function readTable(file: File): Promise<Table | { error: string }> {
  if (!file || !file.name) return { error: "Choose a file first." };
  if (file.size > MAX_BYTES) return { error: "That file is too large. Please keep it under 12 MB, or split it in two." };
  const name = file.name.toLowerCase();
  let grid: string[][] = [];

  if (name.endsWith(".xlsx")) {
    const { default: Excel } = await import("exceljs");
    const wb = new Excel.Workbook();
    try {
      await wb.xlsx.load(await file.arrayBuffer() as unknown as ArrayBuffer);
    } catch {
      return { error: "We could not open that Excel file. Try saving it again as .xlsx, or as a CSV." };
    }
    const sheet = wb.worksheets.find((w) => w.actualRowCount > 1) ?? wb.worksheets[0];
    if (!sheet) return { error: "That Excel file has no sheets." };
    const width = Math.min(sheet.actualColumnCount || sheet.columnCount || 1, 80);
    sheet.eachRow({ includeEmpty: false }, (row) => {
      const cells: string[] = [];
      for (let c = 1; c <= width; c++) cells.push(cellText(row.getCell(c).value));
      grid.push(cells);
    });
  } else if (name.endsWith(".xls")) {
    return { error: "Old .xls files cannot be read. Open it in Excel and choose Save As, then .xlsx or .csv." };
  } else {
    grid = parseDelimited(await file.text());
  }

  grid = grid.filter((r) => r.some((c) => c !== ""));
  if (grid.length < 2) return { error: "The file is empty or has no rows under the headings." };
  const h = Math.max(0, grid.findIndex((r) => r.filter((c) => c !== "").length >= 2));
  const headers = grid[h].map((x, i) => x || `Column ${i + 1}`);
  const rows = grid.slice(h + 1).map((r) => headers.map((_, i) => (r[i] ?? "").trim()));
  return { headers, rows: rows.slice(0, MAX_ROWS) };
}
