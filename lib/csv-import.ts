import type { BloodSugarReading } from "@/app/actions"

export type CsvImportResult = {
  ok: boolean
  readings?: BloodSugarReading[]
  error?: string
  /** Detected source device, when known */
  source?: string
  /** Count of rows skipped due to bad formatting */
  skipped?: number
}

function stripBom(value: string): string {
  return value.replace(/^\uFEFF/, "")
}

/** Best-effort timestamp parser — handles ISO strings, US format, etc. */
function parseTimestamp(s: string): Date | null {
  if (!s) return null
  const d = new Date(s)
  if (!isNaN(d.getTime())) return d
  // LibreView: "MM/DD/YYYY hh:mm:ss" or "MM/DD/YYYY hh:mm"
  const m =
    /^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\s*(AM|PM))?$/i.exec(
      s.trim(),
    )
  if (m) {
    let [, mo, da, yr, hh, mm, ss, pp] = m
    let h = parseInt(hh, 10)
    if (pp?.toUpperCase() === "PM" && h !== 12) h += 12
    if (pp?.toUpperCase() === "AM" && h === 12) h = 0
    const result = new Date(
      parseInt(yr, 10),
      parseInt(mo, 10) - 1,
      parseInt(da, 10),
      h,
      parseInt(mm, 10),
      ss ? parseInt(ss, 10) : 0,
    )
    return isNaN(result.getTime()) ? null : result
  }
  return null
}

function parseNumber(s: string): number | null {
  if (!s) return null
  const cleaned = s.replace(/[^\d.-]/g, "")
  if (!cleaned) return null
  const n = parseFloat(cleaned)
  return isNaN(n) ? null : n
}

/**
 * Split a CSV row on `delimiter`, honoring double-quoted fields (including
 * escaped `""` quotes). CGM exports routinely quote device and patient names.
 */
function splitCsvLine(line: string, delimiter: string): string[] {
  const out: string[] = []
  let current = ""
  let inQuotes = false

  for (let i = 0; i < line.length; i++) {
    const char = line[i]
    if (char === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"'
        i++
      } else {
        inQuotes = !inQuotes
      }
    } else if (char === delimiter && !inQuotes) {
      out.push(current)
      current = ""
    } else {
      current += char
    }
  }
  out.push(current)
  return out
}

/**
 * Parse a CSV exported from Dexcom Clarity, LibreView, Accu-Chek, OneTouch, or
 * any generic CGM/meter application. Handles quoted fields, BOM-prefixed
 * headers, combined timestamp columns, and separate date + time columns.
 */
export function parseCgmCsv(text: string): CsvImportResult {
  if (!text || text.trim().length === 0) {
    return { ok: false, error: "Empty file" }
  }

  const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0)
  if (lines.length < 2) {
    return { ok: false, error: "CSV needs at least 2 rows (header + data)" }
  }

  const headerRaw = stripBom(lines[0])
  const delimiter = headerRaw.includes("\t")
    ? "\t"
    : headerRaw.includes(";") && !headerRaw.includes(",")
      ? ";"
      : ","
  const headers = splitCsvLine(headerRaw, delimiter).map((h) => stripBom(h).trim().toLowerCase())

  // Combined timestamp column: Dexcom "Timestamp (YYYY-MM-DDThh:mm:ss)",
  // LibreView "Device Timestamp", generic "Date/Time", "datetime".
  const timestampIdx = headers.findIndex((h) =>
    /^(device\s+)?timestamp\b|^datetime$|^date\s*[/ ]\s*time$/.test(h),
  )
  // Separate date + time columns: OneTouch "Date","Time" etc.
  const dateIdx = headers.findIndex((h) => /^(device\s+)?date$/.test(h))
  const timeIdx = headers.findIndex((h) => /^(device\s+)?time$/.test(h))

  // Match glucose columns — accept "Glucose Value (mg/dL)",
  // "Historic Glucose mg/dL", "Scan Glucose", "Reading", etc. LibreView
  // splits historic and scan readings across two columns, so keep all of
  // them and use the first one that has a value on each row.
  const valueIdxs = headers
    .map((h, index) => ({ h, index }))
    .filter(
      ({ h }) =>
        /(glucose|reading|bg|cgm|value)/i.test(h) &&
        !/(event|trend|delta|sensor|calibration|insulin|carbs|notes?)/i.test(h),
    )
    .map(({ index }) => index)

  const validTimestampSource =
    timestampIdx >= 0 || (dateIdx >= 0 && timeIdx >= 0) || dateIdx >= 0

  if (!validTimestampSource || valueIdxs.length === 0) {
    return {
      ok: false,
      error:
        "Couldn't locate time and glucose columns. Expected headers like 'Timestamp' and 'Glucose Value' (mg/dL or mmol/L).",
    }
  }

  const readings: BloodSugarReading[] = []
  const isMmol = headers.some((h) => /mmol/i.test(h))
  let skipped = 0

  for (let i = 1; i < lines.length; i++) {
    const cols = splitCsvLine(lines[i], delimiter).map((c) => c.trim())
    const requiredIdx = Math.max(timestampIdx, dateIdx, timeIdx, ...valueIdxs)
    if (cols.length <= requiredIdx) {
      skipped++
      continue
    }

    let t: Date | null = null
    if (timestampIdx >= 0) {
      t = parseTimestamp(cols[timestampIdx])
    } else if (dateIdx >= 0) {
      t = parseTimestamp(
        timeIdx >= 0 ? `${cols[dateIdx]} ${cols[timeIdx]}` : cols[dateIdx],
      )
    }

    let v: number | null = null
    for (const idx of valueIdxs) {
      v = parseNumber(cols[idx] ?? "")
      if (v !== null) break
    }
    if (!t || v === null) {
      skipped++
      continue
    }

    // Convert mmol/L to mg/dL when the header says the column is mmol/L
    // (values below 40 are plainly not mg/dL).
    if (isMmol && v < 40) {
      v = Math.round(v * 18.0182)
    }

    if (v <= 0 || v > 600) {
      skipped++
      continue
    }

    readings.push({
      id: crypto.randomUUID(),
      value: v,
      timestamp: t.toISOString(),
      note: "",
    })
  }

  if (readings.length === 0) {
    return {
      ok: false,
      error: "Could not extract any glucose readings from this CSV.",
    }
  }

  readings.sort(
    (a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime(),
  )

  // Vendor names rarely appear in the header row, so fall back to telling
  // columns: Dexcom ships "Transmitter Time", LibreView ships historic/scan
  // glucose columns, etc.
  const headerText = headers.join(" ")
  const source = /dexcom|transmitter time|event subtype/.test(headerText)
    ? "Dexcom"
    : /libre|historic glucose|scan glucose/.test(headerText)
      ? "FreeStyle Libre"
      : /accu.?chek|smart pix/.test(headerText)
        ? "Accu-Chek"
        : /onetouch|verio/.test(headerText)
          ? "OneTouch"
          : "Generic CGM/meter"

  return { ok: true, readings, source, skipped }
}
