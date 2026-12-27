/**
 * Zero-dependency genuine multi-sheet .xlsx (OOXML) + .csv Exporter
 * Builds a valid ZIP (store method, CRC32) containing Excel sheets:
 *  1. Summary
 *  2. EQ Ledger
 *  3. People Goodwill Bank
 *  4. Help Taken (Reciprocity)
 */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let crc = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC_TABLE[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
  }
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

function encodeUTF8(str) {
  return new TextEncoder().encode(str);
}

function xmlEscape(val) {
  if (val === null || val === undefined) return '';
  return String(val)
    // Strip XML 1.0 illegal control characters (e.g. \x00, \x0B, \x1F copied from WhatsApp)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function toLocalDateStr(isoOrDate) {
  if (!isoOrDate) return '';
  const s = String(isoOrDate);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return s.slice(0, 10);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function colLetter(index) {
  let letter = '';
  let n = index + 1;
  while (n > 0) {
    const rem = (n - 1) % 26;
    letter = String.fromCharCode(65 + rem) + letter;
    n = Math.floor((n - 1) / 26);
  }
  return letter;
}

function buildWorksheetXml(rows, colWidths = []) {
  const colsXml = colWidths.length
    ? `<cols>${colWidths
        .map((w, idx) => `<col min="${idx + 1}" max="${idx + 1}" width="${w}" customWidth="1"/>`)
        .join('')}</cols>`
    : '';

  const rowsXml = rows
    .map((row, rIdx) => {
      const rowNum = rIdx + 1;
      const isHeader = rIdx === 0;
      const cellsXml = row
        .map((cell, cIdx) => {
          const ref = `${colLetter(cIdx)}${rowNum}`;
          const styleAttr = isHeader ? ' s="1"' : '';
          if (typeof cell === 'number' && Number.isFinite(cell)) {
            return `<c r="${ref}"${styleAttr}><v>${cell}</v></c>`;
          }
          const text = xmlEscape(cell);
          return `<c r="${ref}" t="inlineStr"${styleAttr}><is><t>${text}</t></is></c>`;
        })
        .join('');
      return `<row r="${rowNum}">${cellsXml}</row>`;
    })
    .join('');

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  ${colsXml}
  <sheetData>${rowsXml}</sheetData>
</worksheet>`;
}

function createZip(files) {
  const localChunks = [];
  const centralChunks = [];
  let offset = 0;

  for (const file of files) {
    const nameBytes = encodeUTF8(file.name);
    const dataBytes = typeof file.content === 'string' ? encodeUTF8(file.content) : file.content;
    const crc = crc32(dataBytes);
    const size = dataBytes.length;

    // Local file header (30 bytes + name)
    const localHeader = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, 0x04034B50, true); // signature
    lv.setUint16(4, 20, true); // version needed
    lv.setUint16(6, 0x0800, true); // UTF-8 flag
    lv.setUint16(8, 0, true); // store (no compression)
    lv.setUint16(10, 0, true); // mod time
    lv.setUint16(12, 0x5921, true); // mod date
    lv.setUint32(14, crc, true);
    lv.setUint32(18, size, true);
    lv.setUint32(22, size, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    localHeader.set(nameBytes, 30);

    localChunks.push(localHeader, dataBytes);

    // Central directory header (46 bytes + name)
    const centralHeader = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(centralHeader.buffer);
    cv.setUint32(0, 0x02014B50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0x5921, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, size, true);
    cv.setUint32(24, size, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    centralHeader.set(nameBytes, 46);

    centralChunks.push(centralHeader);
    offset += localHeader.length + dataBytes.length;
  }

  const centralSize = centralChunks.reduce((sum, c) => sum + c.length, 0);
  const endRecord = new Uint8Array(22);
  const ev = new DataView(endRecord.buffer);
  ev.setUint32(0, 0x06054B50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const totalLength = offset + centralSize + endRecord.length;
  const out = new Uint8Array(totalLength);
  let pos = 0;
  for (const chunk of [...localChunks, ...centralChunks, endRecord]) {
    out.set(chunk, pos);
    pos += chunk.length;
  }
  return out;
}

export function buildXlsxBytes(sheets) {
  const sheetFiles = sheets.map((s, idx) => ({
    name: `xl/worksheets/sheet${idx + 1}.xml`,
    content: buildWorksheetXml(s.rows, s.widths || [])
  }));

  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
  ${sheets
    .map(
      (_, idx) =>
        `<Override PartName="/xl/worksheets/sheet${idx + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
    )
    .join('\n  ')}
</Types>`;

  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

  const workbook = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    ${sheets
      .map(
        (s, idx) =>
          `<sheet name="${xmlEscape(s.name.slice(0, 31))}" sheetId="${idx + 1}" r:id="rId${idx + 1}"/>`
      )
      .join('\n    ')}
  </sheets>
</workbook>`;

  const workbookRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${sheets
    .map(
      (_, idx) =>
        `<Relationship Id="rId${idx + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${idx + 1}.xml"/>`
    )
    .join('\n  ')}
  <Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="2">
    <font><sz val="11"/><name val="Calibri"/></font>
    <font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>
  </fonts>
  <fills count="3">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF0F2537"/><bgColor indexed="64"/></patternFill></fill>
  </fills>
  <borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="2">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>
  </cellXfs>
</styleSheet>`;

  return createZip([
    { name: '[Content_Types].xml', content: contentTypes },
    { name: '_rels/.rels', content: rootRels },
    { name: 'xl/workbook.xml', content: workbook },
    { name: 'xl/_rels/workbook.xml.rels', content: workbookRels },
    { name: 'xl/styles.xml', content: styles },
    ...sheetFiles
  ]);
}

export function buildEQWorkbookBytes(data) {
  const { contacts = [], eqs = [], favorsTaken = [] } = data;
  const contactMap = new Map(contacts.map((c) => [c.id, c]));

  const totalRec = eqs.length;
  const totalDone = eqs.filter((e) => e.status === 'done').length;
  const totalPartial = eqs.filter((e) => e.status === 'partial').length;
  const totalPending = eqs.filter((e) => e.status === 'recommended').length;
  const totalNotDone = eqs.filter((e) => e.status === 'not_done').length;
  const totalCancelled = eqs.filter((e) => e.status === 'cancelled').length;
  const resolved = totalDone + totalPartial + totalNotDone;
  const successRate = resolved ? Math.round(((totalDone + totalPartial) / resolved) * 100) : 0;

  const summaryRows = [
    ['Metric', 'Value'],
    ['Report Generated', new Date().toLocaleString()],
    ['Total EQs Recommended', totalRec],
    ['EQs Done (Confirmed)', totalDone],
    ['EQs Partially Done', totalPartial],
    ['EQs Pending Charting', totalPending],
    ['EQs Not Done / Regret', totalNotDone],
    ['EQs Cancelled', totalCancelled],
    ['Success Rate (%)', `${successRate}%`],
    ['Total People Obliged', contacts.length],
    ['Favors / Help Taken Back', favorsTaken.length]
  ];

  const ledgerRows = [
    [
      'Logged Date',
      'Obliged Person',
      'Designation / Org',
      'Help Domains',
      'PNR',
      'Train No',
      'Journey Date',
      'Class',
      'Pax',
      'Route',
      'Passenger Name',
      'Channel',
      'Helped By (Colleague)',
      'Status',
      'Notified',
      'Live PNR Status',
      'Notes'
    ],
    ...eqs.map((e) => {
      const c = contactMap.get(e.contactId);
      return [
        toLocalDateStr(e.createdAt),
        c ? c.name : (e.contactNameSnapshot || 'Unknown'),
        c ? [c.designation, c.org].filter(Boolean).join(', ') : '',
        c ? (c.domains || []).join(', ') : '',
        e.pnr || '',
        e.trainNo || '',
        e.journeyDate || '',
        e.travelClass || '',
        Number(e.paxCount || 1),
        e.route || '',
        e.passengerName || '',
        e.channel || 'Own Division',
        e.helpedBy || '',
        e.status || 'recommended',
        ['done', 'partial', 'not_done'].includes(e.status) ? (e.notified ? 'Yes' : 'No') : '',
        e.liveStatus || '',
        e.notes || ''
      ];
    })
  ];

  const peopleRows = [
    [
      'Name',
      'Designation',
      'Organization / Dept',
      'City / Posting',
      'Help Domains',
      'Phone',
      'EQs Recommended',
      'EQs Done',
      'Success Rate (%)',
      'Help Taken Back',
      'Last Obliged',
      'Notes'
    ],
    ...contacts.map((c) => {
      const personEqs = eqs.filter((e) => e.contactId === c.id);
      const rec = personEqs.length;
      const done = personEqs.filter((e) => e.status === 'done' || e.status === 'partial').length;
      const resolvedC = personEqs.filter((e) => ['done', 'partial', 'not_done'].includes(e.status)).length;
      const rate = resolvedC ? Math.round((done / resolvedC) * 100) : 0;
      const taken = favorsTaken.filter((f) => f.contactId === c.id).length;
      const lastDate = personEqs
        .map((e) => e.journeyDate || (e.createdAt || '').slice(0, 10))
        .sort()
        .pop() || '';
      return [
        c.name || '',
        c.designation || '',
        c.org || '',
        c.city || '',
        (c.domains || []).join(', '),
        c.phone || '',
        rec,
        done,
        `${rate}%`,
        taken,
        lastDate,
        c.notes || ''
      ];
    })
  ];

  const favorsRows = [
    ['Date', 'Person', 'Designation / Org', 'What Help Was Taken', 'Notes'],
    ...favorsTaken.map((f) => {
      const c = contactMap.get(f.contactId);
      return [
        f.date || (f.createdAt || '').slice(0, 10),
        c ? c.name : 'Unknown',
        c ? [c.designation, c.org].filter(Boolean).join(', ') : '',
        f.summary || '',
        f.notes || ''
      ];
    })
  ];

  return buildXlsxBytes([
    { name: 'Summary', rows: summaryRows, widths: [28, 24] },
    {
      name: 'EQ Ledger',
      rows: ledgerRows,
      widths: [13, 22, 24, 22, 14, 10, 13, 8, 6, 16, 20, 16, 18, 13, 10, 26, 30]
    },
    {
      name: 'People Goodwill Bank',
      rows: peopleRows,
      widths: [22, 20, 22, 16, 24, 15, 16, 11, 15, 15, 13, 30]
    },
    {
      name: 'Help Taken Back',
      rows: favorsRows,
      widths: [13, 22, 24, 34, 30]
    }
  ]);
}

export function buildCsvString(rows) {
  const escapeCsv = (val) => {
    const s = val === null || val === undefined ? '' : String(val);
    if (/[",\n\r]/.test(s)) {
      return `"${s.replace(/"/g, '""')}"`;
    }
    return s;
  };
  // UTF-8 BOM for clean Excel opening
  return '\uFEFF' + rows.map((r) => r.map(escapeCsv).join(',')).join('\r\n');
}
