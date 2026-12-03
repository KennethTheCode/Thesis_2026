export const INCIDENT_TYPE_OPTIONS = [
  'MEDICAL ASSISTANCE',
  'VEHICULAR',
  'WEATHER',
  'FIRE',
  'FLOOD',
  'AMBULANCE TRANSPORT',
  'SHOOTING',
  'EARTHQUAKE',
  'DROWNING',
]

export const BARANGAY_OPTIONS = [
  'Biñan (Poblacion)',
  'Bungahan',
  'Canlalay',
  'Casile',
  'De La Paz',
  'Ganado',
  'Langkiwa',
  'Loma',
  'Malaban',
  'Malamig',
  'Mampalasan',
  'Platero',
  'San Antonio',
  'San Francisco (Halang)',
  'San Jose',
  'San Vicente',
  'Sto. Domingo',
  'Sto. Niño',
  'Sto. Tomas (Calabuso)',
  'Soro-soro',
  'Timbao',
  'Tubigan',
  'Zapote',
]

export const MONTH_OPTIONS = [
  { value: 1, label: 'January' },
  { value: 2, label: 'February' },
  { value: 3, label: 'March' },
  { value: 4, label: 'April' },
  { value: 5, label: 'May' },
  { value: 6, label: 'June' },
  { value: 7, label: 'July' },
  { value: 8, label: 'August' },
  { value: 9, label: 'September' },
  { value: 10, label: 'October' },
  { value: 11, label: 'November' },
  { value: 12, label: 'December' },
]

export const YEAR_OPTIONS = [2022, 2023, 2024, 2025, 2026]

export const RISK_LEVEL_OPTIONS = ['Low', 'Moderate', 'High']

export const PRIORITY_OPTIONS = ['low', 'medium', 'high', 'critical']

export const REQUIRED_BASE_HEADERS = [
  'incident_type',
  'barangay',
  'latitude',
  'longitude',
]

export const INITIAL_CSV_ROWS = [
  {
    source_record_id: 'LEMS-2023-0842',
    ticket_number: 'TCK-2300842',
    accident_date: '2023-08-12 06:12',
    year: 2023,
    month: 8,
    incident_type: 'DROWNING',
    barangay: 'Malaban',
    latitude: 14.348201,
    longitude: 121.089379,
    description:
      'Emergency water rescue and resuscitation response near Malaban Lakeside Center along Laguna de Bay shoreline; victim transported urgently to hospital.',
    landmark_reference:
      'Emergency water rescue and resuscitation response near Malaban Lakeside Center along Laguna de Bay shoreline; victim transported urgently to hospital.',
    risk_level: 'High',
    status: 'resolved',
  },
]

function parseCsvLine(line) {
  const result = []
  let current = ''
  let inQuotes = false

  for (let i = 0; i < line.length; i += 1) {
    const char = line[i]
    const next = line[i + 1]

    if (char === '"' && inQuotes && next === '"') {
      current += '"'
      i += 1
    } else if (char === '"') {
      inQuotes = !inQuotes
    } else if (char === ',' && !inQuotes) {
      result.push(current.trim())
      current = ''
    } else {
      current += char
    }
  }

  result.push(current.trim())
  return result
}

export function parseHistoricalCsv(csvText) {
  const lines = csvText
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)

  if (lines.length < 2) {
    throw new Error('CSV file must include a header row and at least one incident record.')
  }

  const rawHeaders = parseCsvLine(lines[0])
  const headerMap = {}
  rawHeaders.forEach((h, idx) => {
    headerMap[h.toLowerCase()] = idx
  })

  const getCol = (cols, ...candidates) => {
    for (const key of candidates) {
      const idx = headerMap[key.toLowerCase()]
      if (idx !== undefined && cols[idx] !== undefined && cols[idx] !== '') {
        return cols[idx].trim()
      }
    }
    return ''
  }

  const hasIncident =
    headerMap['incident_type'] !== undefined || headerMap['incident'] !== undefined
  const hasBarangay =
    headerMap['barangay'] !== undefined || headerMap['location'] !== undefined

  if (!hasIncident || !hasBarangay) {
    throw new Error(
      'Unsupported CSV format. Missing required incident_type/Incident or barangay/Location columns.'
    )
  }

  return lines.slice(1).map((line, index) => {
    const cols = parseCsvLine(line)

    const datePart = getCol(cols, 'Date')
    const timePart = getCol(cols, 'Time')
    const accidentDate =
      getCol(cols, 'accident_date') || `${datePart} ${timePart}`.trim() || '2025-01-01 00:00'

    const parsedYear =
      Number(getCol(cols, 'year')) || Number(accidentDate.slice(0, 4)) || new Date().getFullYear()
    const parsedMonth =
      Number(getCol(cols, 'month')) || Number(accidentDate.slice(5, 7)) || 1

    const incidentType = getCol(cols, 'incident_type', 'Incident') || 'MEDICAL ASSISTANCE'
    const barangay =
      getCol(cols, 'barangay', 'Location')
        .replace(/CITY OF BINAN LAGUNA R4-?\s*A/gi, '')
        .trim() || 'Biñan (Poblacion)'

    const description =
      getCol(cols, 'Description', 'landmark_reference') || `${barangay}, City of Biñan`

    const lat = Number(getCol(cols, 'latitude', 'lat')) || 14.3396
    const lng = Number(getCol(cols, 'longitude', 'lng')) || 121.0803

    return {
      source_record_id:
        getCol(cols, 'source_record_id', 'reference_no') ||
        `LEMS-${parsedYear}-${String(index + 1).padStart(4, '0')}`,
      ticket_number:
        getCol(cols, 'ticket_number') ||
        `TCK-${String(parsedYear).slice(-2)}${String(index + 1).padStart(5, '0')}`,
      accident_date: accidentDate,
      year: parsedYear,
      month: parsedMonth,
      incident_type: incidentType,
      barangay,
      latitude: lat,
      longitude: lng,
      description,
      landmark_reference: description,
      risk_level: getCol(cols, 'Risk_Level', 'risk_level') || 'Moderate',
      status: (getCol(cols, 'status') || 'resolved').toLowerCase(),
    }
  })
}