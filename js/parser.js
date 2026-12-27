/**
 * Indian Railways WhatsApp EQ Message Smart Parser
 * Extracts PNR, Train No., Journey Date, Class, Pax count, Route, Channel,
 * Phone number, Passenger hint, and matches existing contacts from raw text.
 */

const MONTHS = {
  jan: 0, january: 0,
  feb: 1, february: 1,
  mar: 2, march: 2,
  apr: 3, april: 3,
  may: 4,
  jun: 5, june: 5,
  jul: 6, july: 6,
  aug: 7, august: 7,
  sep: 8, sept: 8, september: 8,
  oct: 9, october: 9,
  nov: 10, november: 10,
  dec: 11, december: 11
};

const CLASS_PATTERNS = [
  { regex: /\b(?:1A|1AC|1st\s*AC|First\s*AC|First\s*Class\s*AC)\b/i, value: '1A' },
  { regex: /\b(?:2A|2AC|2nd\s*AC|Second\s*AC|AC\s*2\s*Tier)\b/i, value: '2A' },
  { regex: /\b(?:3E|3AC\s*Economy|AC\s*3\s*Economy)\b/i, value: '3E' },
  { regex: /\b(?:3A|3AC|3rd\s*AC|Third\s*AC|AC\s*3\s*Tier)\b/i, value: '3A' },
  { regex: /\b(?:EC|Exec(?:utive)?\s*Chair|Anubhuti|EA)\b/i, value: 'EC' },
  { regex: /\b(?:CC|AC\s*Chair(?:\s*Car)?)\b/i, value: 'CC' },
  { regex: /\b(?:SL|Sleeper)\b/i, value: 'SL' },
  { regex: /\b(?:2S|Second\s*Sitting)\b/i, value: '2S' },
  { regex: /\b(?:FC|First\s*Class)\b/i, value: 'FC' }
];

function pad2(n) {
  return String(n).padStart(2, '0');
}

function toIsoDate(year, monthIndex, day) {
  const d = new Date(year, monthIndex, day);
  if (
    Number.isNaN(d.getTime()) ||
    d.getFullYear() !== year ||
    d.getMonth() !== monthIndex ||
    d.getDate() !== day
  ) {
    return '';
  }
  return `${year}-${pad2(monthIndex + 1)}-${pad2(day)}`;
}

function resolveYearForMonthDay(monthIndex, day, refDate) {
  const ref = refDate instanceof Date ? refDate : new Date();
  const currentYear = ref.getFullYear();
  const candidate = new Date(currentYear, monthIndex, day);
  const diffDays = (candidate - new Date(ref.getFullYear(), ref.getMonth(), ref.getDate())) / 86400000;
  // If date is more than 60 days in the past, assume next year (e.g., booking Jan train in Dec)
  if (diffDays < -60) {
    return currentYear + 1;
  }
  return currentYear;
}

function extractPnrAndPhone(text) {
  let pnr = '';
  let phone = '';

  // 1. Explicit PNR label (allows spaces or hyphens inside 10 digits)
  const explicitPnr = text.match(/PNR(?:\s*(?:No\.?|Number|#|:|-))*\s*([0-9][0-9\s-]{8,13}[0-9])/i);
  if (explicitPnr) {
    const digits = explicitPnr[1].replace(/\D/g, '');
    if (digits.length === 10) {
      pnr = digits;
    }
  }

  // 2. Explicit phone label or +91 prefix
  const explicitPhone = text.match(/(?:(?:mob(?:ile)?|ph(?:one)?|cell|contact|call|tel|whatsapp|wa)\.?\s*[:\-]?\s*(?:\+?91[\s-]?)?|\+91[\s-]?)([6-9]\d{2}[\s-]?\d{3}[\s-]?\d{4})\b/i);
  if (explicitPhone) {
    const digits = explicitPhone[1].replace(/\D/g, '');
    if (digits.length === 10 && digits !== pnr) {
      phone = digits;
    }
  }

  // 3. Fallback: scan all standalone 10-digit numbers (including 3-3-4 or 4-6 hyphenated)
  const tenDigitMatches = [...text.matchAll(/(?<!\d)(\d{3}[\s-]?\d{3}[\s-]?\d{4}|\d{10})(?!\d)/g)];
  for (const m of tenDigitMatches) {
    const digits = m[1].replace(/\D/g, '');
    if (digits.length !== 10) continue;
    if (digits === pnr || digits === phone) continue;

    // Indian Railways PNRs start with 1-8 (zone code). Mobile numbers start with 6-9.
    // If PNR not yet found, first 10-digit number starting 1-8 is usually the PNR.
    if (!pnr && /^[1-8]/.test(digits)) {
      pnr = digits;
    } else if (!phone && /^[6-9]/.test(digits)) {
      phone = digits;
    } else if (!pnr) {
      pnr = digits;
    }
  }

  return { pnr, phone };
}

function extractTrainNo(text, pnr, phone) {
  // Remove PNR and phone so their digits aren't misread
  let cleaned = text;
  if (pnr) cleaned = cleaned.replace(new RegExp(pnr.split('').join('[\\s-]?'), 'g'), ' ');
  if (phone) cleaned = cleaned.replace(new RegExp(phone.split('').join('[\\s-]?'), 'g'), ' ');

  // 1. Explicit train label (allows any 5-digit Indian Railways train number)
  const explicit = cleaned.match(/(?:train(?:\s*no\.?)?|tr\.?\s*no\.?|t\.?\s*no\.?)\s*[:#\-]?\s*(\d{5})\b/i);
  if (explicit) return explicit[1];

  // 2. Standalone 5-digit Indian Railways train number (0/1/2 Express/Special, 5/6/7 Passenger/MEMU/DEMU)
  const standalone = cleaned.match(/(?<!\d)([012567]\d{4})(?!\d)/);
  if (standalone) return standalone[1];

  return '';
}

function extractDate(text, refDate = new Date()) {
  const today = new Date(refDate.getFullYear(), refDate.getMonth(), refDate.getDate());

  // 1. DD/MM/YYYY or DD-MM-YYYY or DD.MM.YYYY (and 2-digit year)
  const numeric = text.match(/(?<!\d)(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})(?!\d)/);
  if (numeric) {
    const d = parseInt(numeric[1], 10);
    const m = parseInt(numeric[2], 10);
    let y = parseInt(numeric[3], 10);
    if (y < 100) y += 2000;
    if (d >= 1 && d <= 31 && m >= 1 && m <= 12) {
      const iso = toIsoDate(y, m - 1, d);
      if (iso) return iso;
    }
  }

  // 1b. Short DD/MM or DD-MM without year (e.g., 28/12 or 02-01)
  const shortNumeric = text.match(/(?<!\d)(\d{1,2})[\/\-](\d{1,2})(?![\/\-\d])/);
  if (shortNumeric) {
    const d = parseInt(shortNumeric[1], 10);
    const m = parseInt(shortNumeric[2], 10);
    if (d >= 1 && d <= 31 && m >= 1 && m <= 12) {
      const y = resolveYearForMonthDay(m - 1, d, today);
      const iso = toIsoDate(y, m - 1, d);
      if (iso) return iso;
    }
  }

  // 2. DD Mon YYYY or DDth Mon (e.g., 28 Dec, 28th December 2026, 28-Dec-26)
  const dMon = text.match(/(?<!\d)(\d{1,2})(?:st|nd|rd|th)?[\s\-\/,]*(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)(?:[\s\-\/,]*(\d{2,4}))?\b/i);
  if (dMon) {
    const d = parseInt(dMon[1], 10);
    const m = MONTHS[dMon[2].toLowerCase()];
    let y = dMon[3] ? parseInt(dMon[3], 10) : resolveYearForMonthDay(m, d, today);
    if (y < 100) y += 2000;
    const iso = toIsoDate(y, m, d);
    if (iso) return iso;
  }

  // 3. Mon DD, YYYY (e.g., Dec 28, Jan 5 2027)
  const monD = text.match(/\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)[\s\-\/.,]+(\d{1,2})(?:st|nd|rd|th)?(?:[\s,\/\-]+(\d{2,4}))?\b/i);
  if (monD) {
    const m = MONTHS[monD[1].toLowerCase()];
    const d = parseInt(monD[2], 10);
    let y = monD[3] ? parseInt(monD[3], 10) : resolveYearForMonthDay(m, d, today);
    if (y < 100) y += 2000;
    const iso = toIsoDate(y, m, d);
    if (iso) return iso;
  }

  // 4. Relative words
  if (/\b(?:day\s+after\s+tomorrow|parso)\b/i.test(text)) {
    const dt = new Date(today);
    dt.setDate(dt.getDate() + 2);
    return toIsoDate(dt.getFullYear(), dt.getMonth(), dt.getDate());
  }
  if (/\b(?:tomorrow|tmrw|tmr|kal)\b/i.test(text)) {
    const dt = new Date(today);
    dt.setDate(dt.getDate() + 1);
    return toIsoDate(dt.getFullYear(), dt.getMonth(), dt.getDate());
  }
  if (/\b(?:today|tonight|aaj)\b/i.test(text)) {
    return toIsoDate(today.getFullYear(), today.getMonth(), today.getDate());
  }

  return '';
}

function extractClass(text) {
  for (const item of CLASS_PATTERNS) {
    if (item.regex.test(text)) return item.value;
  }
  return '';
}

function extractPax(text) {
  const m1 = text.match(/\b(\d{1,2})\s*(?:pax|passengers?|berths?|seats?|tickets?|persons?|adults?|members?|people|berth|seat|ticket|person|p)\b/i);
  if (m1) {
    const n = parseInt(m1[1], 10);
    if (n >= 1 && n <= 12) return n;
  }
  const m2 = text.match(/(?:pax|passengers?|berths?|seats?|nos?\.?)\s*[:=\-]?\s*(\d{1,2})\b/i);
  if (m2) {
    const n = parseInt(m2[1], 10);
    if (n >= 1 && n <= 12) return n;
  }
  return 1;
}

function extractRoute(text) {
  const STOP_WORDS = new Set(['PNR', 'DOJ', 'EQ', 'HQ', 'AC', 'SL', 'WL', 'RAC', 'CNF', 'SIR', 'PLS', 'FOR', 'THE', 'AND', 'VIA', 'MOB', 'PAX', 'REQ', 'BY', 'OF', 'IN', 'ON', 'AT', 'TO', 'FROM', 'JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC']);
  // Station codes like NDLS to MMCT, BCT-NDLS, HWH -> NDLS, or lowercase ndls to mmct
  const codePair = text.match(/\b([A-Za-z]{2,5})\s*(?:to|->|→|-)\s*([A-Za-z]{2,5})\b/);
  if (codePair) {
    const a = codePair[1];
    const b = codePair[2];
    const aUp = a.toUpperCase();
    const bUp = b.toUpperCase();
    const looksLikeCode = (s) => s === s.toUpperCase() || (s === s.toLowerCase() && s.length <= 4 && !/^(help|book|with|from|that|this|have|will|need|seat|time|date|name)$/.test(s));
    if (looksLikeCode(a) && looksLikeCode(b) && !STOP_WORDS.has(aUp) && !STOP_WORDS.has(bUp)) {
      return `${aUp} → ${bUp}`;
    }
  }
  // City names like "Delhi to Mumbai"
  const cityPair = text.match(/\b(?:from\s+)?([A-Z][a-z]{2,15}(?:\s+[A-Z][a-z]{2,12})?)\s+to\s+([A-Z][a-z]{2,15}(?:\s+[A-Z][a-z]{2,12})?)\b/);
  if (cityPair) {
    const from = cityPair[1].trim();
    const to = cityPair[2].trim();
    if (!/^(Sir|Please|Kindly|Help|Request|Confirm|Book)$/i.test(from)) {
      return `${from} → ${to}`;
    }
  }
  return '';
}

function extractPassengerHint(text) {
  const m = text.match(/(?:passenger(?:s)?|pax\s*name|name(?:s)?|traveller(?:s)?)\s*[:\-]\s*([^\n,;()]{2,55})/i);
  if (m) return m[1].trim();
  return '';
}

function extractChannelHint(text) {
  if (/\b(?:HQ|Head\s*Quarters?|Headquarters)\b/i.test(text)) return 'HQ Quota';
  if (/\b(?:other\s*zone|batchmate|colleague|via\s+\w+)\b/i.test(text)) return 'Via Colleague';
  return '';
}

function matchExistingContact(text, contacts = []) {
  if (!contacts.length || !text.trim()) return null;
  const lower = text.toLowerCase();
  const digitsOnly = text.replace(/\D/g, '');

  // 1. Exact phone match (strongest signal)
  for (const c of contacts) {
    const cPhone = (c.phone || '').replace(/\D/g, '').slice(-10);
    if (cPhone.length === 10 && digitsOnly.includes(cPhone)) {
      return c;
    }
  }

  // 2. Full name match or distinctive surname/token match
  let best = null;
  let bestScore = 0;

  for (const c of contacts) {
    const name = (c.name || '').trim().toLowerCase();
    if (!name) continue;
    if (lower.includes(name)) {
      const score = 100 + name.length;
      if (score > bestScore) {
        bestScore = score;
        best = c;
      }
      continue;
    }
    // Check significant name tokens (ignore titles like Dr, Mr, Shri, Smt, IPS, IAS)
    const tokens = name
      .replace(/\b(dr|mr|mrs|ms|shri|smt|prof|col|brig|capt|justice|adv|er|ca|ias|ips|irs|irts|ifs|sir|ji)\b\.?/g, ' ')
      .split(/\s+/)
      .filter((t) => t.length >= 3);

    let matchedTokens = 0;
    for (const tok of tokens) {
      const escaped = tok.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (new RegExp(`\\b${escaped}\\b`, 'i').test(lower)) {
        matchedTokens++;
      }
    }
    if (matchedTokens > 0) {
      const score = matchedTokens * 30 + (c.org && lower.includes(c.org.toLowerCase()) ? 25 : 0);
      if (score > bestScore) {
        bestScore = score;
        best = c;
      }
    }
  }

  return best;
}

export function parseWhatsAppEQ(rawText, contacts = [], refDate = new Date()) {
  const text = (rawText || '').trim();
  if (!text) {
    return {
      pnr: '',
      trainNo: '',
      journeyDate: '',
      travelClass: '',
      paxCount: 1,
      route: '',
      passengerName: '',
      phone: '',
      channel: '',
      matchedContact: null,
      fieldsFound: 0
    };
  }

  const { pnr, phone } = extractPnrAndPhone(text);
  const trainNo = extractTrainNo(text, pnr, phone);
  const journeyDate = extractDate(text, refDate);
  const travelClass = extractClass(text);
  const paxCount = extractPax(text);
  const route = extractRoute(text);
  const passengerName = extractPassengerHint(text);
  const channel = extractChannelHint(text);
  const matchedContact = matchExistingContact(text, contacts);

  const fieldsFound = [pnr, trainNo, journeyDate, travelClass, route, passengerName, matchedContact]
    .filter(Boolean).length;

  return {
    pnr,
    trainNo,
    journeyDate,
    travelClass,
    paxCount,
    route,
    passengerName,
    phone,
    channel,
    matchedContact,
    fieldsFound
  };
}
