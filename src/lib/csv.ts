import { isReservedRecipientDomain } from './resendBatch'

export interface ParsedEmployeeRow {
  full_name: string
  email: string
  department: string
  role?: string
}

export interface CsvSkippedRow {
  line: number
  reason: string
  raw: string
}

export interface ParsedEmployeeCsvResult {
  rows: ParsedEmployeeRow[]
  skipped: CsvSkippedRow[]
  headerError?: string
}

export const SAMPLE_EMPLOYEE_CSV = [
  'Name,Email,Department',
  'Jane Doe,jane.doe@company.com,Operations',
  'John Smith,john.smith@company.com,Safety',
].join('\n')

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

/**
 * Parses a CSV with a header row containing Name, Email, Department (and optional Role),
 * reporting skipped invalid, reserved-domain, or duplicate rows so admins can review before sending invites.
 */
export function parseEmployeeCsvDetailed(text: string): ParsedEmployeeCsvResult {
  const clean = text.replace(/^\uFEFF/, '')
  const rawLines = clean.split(/\r?\n/)
  const nonEmptyLines: { lineNo: number; text: string }[] = []
  rawLines.forEach((raw, idx) => {
    const trimmed = raw.trim()
    if (trimmed) nonEmptyLines.push({ lineNo: idx + 1, text: trimmed })
  })

  if (nonEmptyLines.length < 2) {
    return {
      rows: [],
      skipped: [],
      headerError: 'CSV must include a header row (Name, Email, Department) and at least one employee row.',
    }
  }

  const firstLine = nonEmptyLines[0]!.text
  const delimiter = !firstLine.includes(',') && firstLine.includes(';') ? ';' : ','

  function splitLine(line: string): string[] {
    const out: string[] = []
    let cur = ''
    let inQuotes = false
    for (let i = 0; i < line.length; i++) {
      const ch = line[i]!
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          cur += '"'
          i++
        } else {
          inQuotes = !inQuotes
        }
      } else if (ch === delimiter && !inQuotes) {
        out.push(cur.trim())
        cur = ''
      } else {
        cur += ch
      }
    }
    out.push(cur.trim())
    return out
  }

  const header = splitLine(firstLine).map((h) => h.toLowerCase())
  const nameIdx = header.findIndex((h) => h.includes('name'))
  const emailIdx = header.findIndex((h) => h.includes('email'))
  const deptIdx = header.findIndex((h) => h.includes('department') || h.includes('audience') || h.includes('team'))
  const roleIdx = header.findIndex((h) => h === 'role' || h.includes('role'))
  if (nameIdx === -1 || emailIdx === -1) {
    return {
      rows: [],
      skipped: [],
      headerError: 'Missing required columns. Header row must include Name and Email (Department recommended).',
    }
  }

  const rows: ParsedEmployeeRow[] = []
  const skipped: CsvSkippedRow[] = []
  const seenEmails = new Set<string>()

  for (const entry of nonEmptyLines.slice(1)) {
    const cells = splitLine(entry.text)
    const full_name = cells[nameIdx]?.trim() ?? ''
    const email = (cells[emailIdx]?.trim() ?? '').toLowerCase()
    const department = (deptIdx !== -1 ? cells[deptIdx]?.trim() : '') || 'General'
    const rawRole = roleIdx !== -1 ? cells[roleIdx]?.trim().toLowerCase() : undefined

    if (!full_name) {
      skipped.push({ line: entry.lineNo, reason: 'Missing Name', raw: entry.text })
      continue
    }
    if (!email || !EMAIL_RE.test(email)) {
      skipped.push({ line: entry.lineNo, reason: `Invalid or missing Email (${email || 'empty'})`, raw: entry.text })
      continue
    }
    const reservedDomain = isReservedRecipientDomain(email)
    if (reservedDomain) {
      skipped.push({
        line: entry.lineNo,
        reason: `Reserved test domain (${reservedDomain}) cannot receive Resend emails`,
        raw: entry.text,
      })
      continue
    }
    if (seenEmails.has(email)) {
      skipped.push({ line: entry.lineNo, reason: `Duplicate Email (${email})`, raw: entry.text })
      continue
    }

    seenEmails.add(email)
    rows.push({
      full_name,
      email,
      department,
      ...(rawRole && ['employee', 'hr', 'manager', 'admin'].includes(rawRole) ? { role: rawRole } : {}),
    })
  }

  return { rows, skipped }
}

/**
 * Parses a CSV with a header row containing Name, Email, Department (and optional Role).
 * Handles UTF-8 BOM, quoted values with commas, and semicolon-delimited spreadsheets.
 */
export function parseEmployeeCsv(text: string): ParsedEmployeeRow[] {
  return parseEmployeeCsvDetailed(text).rows
}


export interface CsvColumn<T> {
  header: string
  value: (row: T) => unknown
}

export interface CsvSection {
  title?: string
  headers: string[]
  rows: unknown[][]
}

/**
 * Escapes a cell value according to RFC 4180 and guards string cells against
 * spreadsheet formula injection (=, +, -, @, tab, CR) when opened in Excel/Sheets.
 */
export function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return ''

  let str: string
  if (value instanceof Date) {
    str = Number.isNaN(value.getTime()) ? '' : value.toISOString()
  } else if (typeof value === 'boolean') {
    str = value ? 'Yes' : 'No'
  } else if (typeof value === 'number') {
    str = Number.isFinite(value) ? String(value) : ''
  } else {
    str = String(value)
    // Protect non-numeric strings starting with formula trigger chars
    if (/^[=+\-@\t\r]/.test(str) && !/^-\d+(\.\d+)?$/.test(str)) {
      str = `'${str}`
    }
  }

  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`
  }
  return str
}

/**
 * Serializes a typed data table into an RFC-4180 CSV string with optional UTF-8 BOM.
 */
export function serializeTableToCsv<T>(
  columns: readonly CsvColumn<T>[],
  rows: readonly T[],
  options: { includeBom?: boolean; lineEnding?: '\r\n' | '\n' } = {},
): string {
  const { includeBom = true, lineEnding = '\r\n' } = options
  const headerLine = columns.map((c) => escapeCsvCell(c.header)).join(',')
  const bodyLines = rows.map((row) => columns.map((c) => escapeCsvCell(c.value(row))).join(','))
  const csv = [headerLine, ...bodyLines].join(lineEnding)
  return includeBom ? `\uFEFF${csv}` : csv
}

/**
 * Serializes one or more labeled KPI sections into a single offline CSV workbook.
 */
export function serializeSectionsToCsv(
  sections: readonly CsvSection[],
  options: { includeBom?: boolean; lineEnding?: '\r\n' | '\n' } = {},
): string {
  const { includeBom = true, lineEnding = '\r\n' } = options
  const blocks: string[] = []

  for (const section of sections) {
    const lines: string[] = []
    if (section.title) {
      lines.push(escapeCsvCell(section.title))
    }
    if (section.headers.length) {
      lines.push(section.headers.map(escapeCsvCell).join(','))
    }
    for (const row of section.rows) {
      lines.push(row.map(escapeCsvCell).join(','))
    }
    if (lines.length) {
      blocks.push(lines.join(lineEnding))
    }
  }

  const csv = blocks.join(`${lineEnding}${lineEnding}`)
  return includeBom ? `\uFEFF${csv}` : csv
}

/**
 * Triggers a client-side file download for a CSV string.
 */
export function downloadCsvFile(csvContent: string, filename: string): void {
  const safeName = filename.toLowerCase().endsWith('.csv') ? filename : `${filename}.csv`
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = safeName
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  URL.revokeObjectURL(url)
}

/**
 * Convenience helper to serialize a typed data table and download it as CSV.
 * Returns the number of data rows exported.
 */
export function exportTableToCsv<T>(params: {
  filename: string
  columns: readonly CsvColumn<T>[]
  rows: readonly T[]
}): number {
  const csv = serializeTableToCsv(params.columns, params.rows, { includeBom: true })
  downloadCsvFile(csv, params.filename)
  return params.rows.length
}

