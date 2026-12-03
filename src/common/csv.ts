import type { Response } from 'express'

export type CsvCell = string | number | null | undefined

/**
 * One CSV cell (RFC 4180): quoted when it holds a comma, quote or line break. Text that a spreadsheet would run
 * as a formula (= + - @ tab CR at the start) gets a leading apostrophe; numbers are written as they are.
 */
export function csvCell(value: CsvCell): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'number') return String(value)
  const text = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

/** Header + rows, CRLF line ends, with a BOM so Excel opens UTF-8 (Urdu names, ₨) correctly. */
export function toCsv(header: string[], rows: CsvCell[][]): string {
  return `\uFEFF${[header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n')}\r\n`
}

/** Paisa → rupees as a plain number, e.g. 1_500_50 → 1500.5 (written "1500.5", which spreadsheets read as a number). */
export function rupees(paisa: number): number {
  return paisa / 100
}

/** Sends a CSV download. */
export function sendCsv(res: Response, filename: string, body: string): void {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8')
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`)
  res.setHeader('Cache-Control', 'no-store')
  res.send(body)
}
