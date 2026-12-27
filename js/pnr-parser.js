/**
 * ConfirmTkt / Indian Railways PNR Status Parser
 * Strictly extracts ONLY Current Status (never Booking Status) so waitlisted
 * tickets that confirm are never double-counted as Partial.
 */

const STATUS_TOKEN_REGEX =
  /\b(CNF(?:[\s\/,-]+[A-Z]{1,2}\d{1,2}[\s\/,-]+\d{1,3}(?:[\s\/,-]+(?:LB|MB|UB|SL|SU|WS|NC|SM))?)?|Confirmed|RAC[\s\/-]*\d*|GNWL[\s\/-]*\d+|RLWL[\s\/-]*\d+|PQWL[\s\/-]*\d+|TQWL[\s\/-]*\d+|WL[\s\/-]*\d+|CAN(?:\/MOD)?|Cancelled)\b/gi;

const MARKETING_LINE_REGEX =
  /\b(?:chances|probability|prediction|guarantee|refund|free cancellation|alternates|train ticket|book now|confirmtkt|download app|trip guarantee|travel guarantee|faq|what is|how to)\b/i;

export function parsePnrPageText(rawText, expectedPnr = '', domCurrentStatuses = []) {
  const text = String(rawText || '').replace(/\r/g, '\n');
  const compact = text.replace(/[ \t]+/g, ' ');

  if (!compact.trim() && (!Array.isArray(domCurrentStatuses) || domCurrentStatuses.length === 0)) {
    return { recognized: false, reason: 'empty' };
  }

  // Detect invalid / flushed / not found PNR
  if (
    /\b(?:flushed\s*pnr|invalid\s*pnr|pnr\s*(?:number\s*)?(?:not\s*found|does\s*not\s*exist|expired)|no\s*record\s*found)\b/i.test(
      compact
    )
  ) {
    return {
      recognized: true,
      invalid: true,
      chartPrepared: false,
      passengers: [],
      berths: [],
      suggestedStatus: null,
      summary: 'Invalid / Flushed PNR'
    };
  }

  // Detect chart preparation status
  let chartPrepared = null;
  if (/\bchart\s+not\s+prepared\b/i.test(compact)) {
    chartPrepared = false;
  } else if (/\bchart\s+prepared\b/i.test(compact)) {
    chartPrepared = true;
  }

  let passengers = [];

  // Priority 1: Structured DOM extraction of ONLY the "Current Status" column/fields
  if (Array.isArray(domCurrentStatuses) && domCurrentStatuses.length > 0) {
    for (const rawItem of domCurrentStatuses) {
      const cleaned = String(rawItem || '').trim();
      if (!cleaned) continue;
      const match = cleaned.match(STATUS_TOKEN_REGEX);
      if (match && match.length > 0) {
        passengers.push(classifyStatusToken(match[0]));
      }
    }
  }

  // Priority 2: Smart text-based fallback (header-order aware, never double-counts Booking + Current)
  if (passengers.length === 0) {
    passengers = extractCurrentStatusesFromText(compact);
  }

  const berths = [];
  for (const p of passengers) {
    if (p.berth) berths.push(p.berth);
  }
  if (berths.length === 0 && passengers.some((p) => p.kind === 'cnf')) {
    const berthMatches = [
      ...compact.matchAll(
        /\bCNF[\s\/,-]+([A-Z]{1,2}\d{1,2})[\s\/,-]+(\d{1,3})(?:[\s\/,-]+(LB|MB|UB|SL|SU|WS))?\b/gi
      )
    ];
    for (const bm of berthMatches) {
      berths.push(`${bm[1].toUpperCase()}/${bm[2]}${bm[3] ? '/' + bm[3].toUpperCase() : ''}`);
    }
  }

  const hasPnrContext =
    !expectedPnr || compact.replace(/\D/g, '').includes(expectedPnr.replace(/\D/g, ''));
  if (passengers.length === 0 && chartPrepared === null) {
    return { recognized: false, reason: 'loading' };
  }
  if (passengers.length === 0 && !hasPnrContext) {
    return { recognized: false, reason: 'no_pnr_match' };
  }

  const counts = { cnf: 0, rac: 0, wl: 0, can: 0 };
  for (const p of passengers) {
    counts[p.kind]++;
  }

  const activeTotal = counts.cnf + counts.rac + counts.wl;
  let suggestedStatus = 'recommended';

  if (passengers.length > 0 && counts.can === passengers.length) {
    suggestedStatus = 'cancelled';
  } else if (activeTotal > 0 && counts.cnf === activeTotal) {
    suggestedStatus = 'done';
  } else if (counts.cnf > 0 && (counts.wl > 0 || counts.rac > 0) && chartPrepared === true) {
    suggestedStatus = 'partial';
  } else if (counts.cnf === 0 && activeTotal > 0 && chartPrepared === true) {
    suggestedStatus = 'not_done';
  } else {
    suggestedStatus = 'recommended';
  }

  const uniqueBerths = [...new Set(berths)];
  const statusPieces = [];
  if (counts.cnf) statusPieces.push(`${counts.cnf} CNF`);
  if (counts.rac) statusPieces.push(`${counts.rac} RAC`);
  if (counts.wl) statusPieces.push(`${counts.wl} WL`);
  if (counts.can) statusPieces.push(`${counts.can} CAN`);

  let summary = statusPieces.join(', ') || 'Status Checked';
  if (uniqueBerths.length) summary += ` (${uniqueBerths.join(', ')})`;
  if (chartPrepared === true) summary += ' · Chart Prepared';
  else if (chartPrepared === false) summary += ' · Chart Not Prepared';

  return {
    recognized: true,
    invalid: false,
    chartPrepared,
    passengers,
    counts,
    berths: uniqueBerths,
    suggestedStatus,
    summary
  };
}

function detectHeaderOrder(compactText) {
  const lower = compactText.toLowerCase();
  const idxCurrent = lower.indexOf('current status');
  const idxBooking = lower.indexOf('booking status');
  if (idxCurrent !== -1 && idxBooking !== -1) {
    return {
      hasBothHeaders: true,
      currentFirst: idxCurrent < idxBooking
    };
  }
  return {
    hasBothHeaders: false,
    currentFirst: false // IndianRail default: Booking Status then Current Status
  };
}

function extractCurrentStatusesFromText(compactText) {
  const lines = compactText
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  const { hasBothHeaders, currentFirst } = detectHeaderOrder(compactText);
  const passengers = [];

  // Strategy A: Explicit "Passenger N" / "Pax N" blocks
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^(?:passenger|pax)\s*\d+\b/i.test(line)) {
      const blockLines = [line];
      for (let j = i + 1; j < Math.min(lines.length, i + 5); j++) {
        if (/^(?:passenger|pax)\s*\d+\b/i.test(lines[j])) break;
        blockLines.push(lines[j]);
      }
      const windowText = blockLines.join(' | ');

      // Prefer text immediately after explicit "Current Status" label (stopping before "Booking Status")
      const currSectionMatch = windowText.match(/current\s*status\s*[:|-]?\s*([^|]+)/i);
      if (currSectionMatch) {
        const currTok = currSectionMatch[1].match(STATUS_TOKEN_REGEX);
        if (currTok && currTok.length) {
          passengers.push(classifyStatusToken(currTok[0]));
          continue;
        }
      }

      const tokens = [...windowText.matchAll(STATUS_TOKEN_REGEX)].map((m) => m[1].trim());
      if (tokens.length >= 2) {
        passengers.push(classifyStatusToken(currentFirst ? tokens[0] : tokens[tokens.length - 1]));
      } else if (tokens.length === 1) {
        passengers.push(classifyStatusToken(tokens[0]));
      }
    }
  }
  if (passengers.length > 0) return passengers;

  // Strategy B: Explicit "Current Status: <token>" lines (ignoring "Booking Status" lines completely)
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^current\s*status\b/i.test(line)) {
      const inlineTok = line.replace(/^current\s*status\s*[:|-]?/i, '').match(STATUS_TOKEN_REGEX);
      if (inlineTok && inlineTok.length) {
        passengers.push(classifyStatusToken(inlineTok[0]));
      } else if (i + 1 < lines.length && !/^booking\s*status\b/i.test(lines[i + 1])) {
        const nextTok = lines[i + 1].match(STATUS_TOKEN_REGEX);
        if (nextTok && nextTok.length && !MARKETING_LINE_REGEX.test(lines[i + 1])) {
          passengers.push(classifyStatusToken(nextTok[0]));
        }
      }
    }
  }
  if (passengers.length > 0) return passengers;

  // Strategy C: Tabular layout starting after Booking Status / Current Status headers
  // Handles BOTH single-line rows ("RLWL 4 | CNF B2 34") AND stacked mobile rows where
  // Booking Status and Current Status appear on consecutive lines!
  let startIdx = 0;
  for (let i = 0; i < lines.length; i++) {
    if (/\b(?:current\s*status|booking\s*status)\b/i.test(lines[i])) {
      startIdx = i + 1;
    }
  }

  const standaloneTokens = [];
  for (let i = startIdx; i < lines.length; i++) {
    const line = lines[i];
    if (MARKETING_LINE_REGEX.test(line)) continue;
    if (/^booking\s*status\b/i.test(line)) continue;
    // Stop if we clearly left the passenger status section (FAQ / footer / train schedule)
    if (/^(?:faq|frequently\s+asked|disclaimer|train\s+schedule|about\s+pnr|live\s+train)/i.test(line)) {
      break;
    }

    const tokens = [...line.matchAll(STATUS_TOKEN_REGEX)].map((m) => m[1].trim());
    if (tokens.length >= 2) {
      // Same row has both Booking & Current status -> take ONLY Current Status
      passengers.push(classifyStatusToken(currentFirst ? tokens[0] : tokens[tokens.length - 1]));
    } else if (
      tokens.length === 1 &&
      /^(?:CNF|Confirmed|RAC|GNWL|RLWL|PQWL|TQWL|WL|CAN|Cancelled)/i.test(line)
    ) {
      standaloneTokens.push(tokens[0]);
    }
  }

  if (passengers.length > 0) return passengers;

  // If both "Booking Status" and "Current Status" headers exist and values appeared on
  // separate consecutive lines (e.g. ConfirmTkt mobile: line1=CNF, line2=RLWL), pair them
  // and keep ONLY the Current Status half of each pair!
  if (standaloneTokens.length > 0) {
    if (hasBothHeaders && standaloneTokens.length >= 2 && standaloneTokens.length % 2 === 0) {
      for (let i = 0; i < standaloneTokens.length; i += 2) {
        const chosen = currentFirst ? standaloneTokens[i] : standaloneTokens[i + 1];
        passengers.push(classifyStatusToken(chosen));
      }
    } else {
      for (const tok of standaloneTokens) {
        passengers.push(classifyStatusToken(tok));
      }
    }
  }

  return passengers;
}

function classifyStatusToken(raw) {
  const token = String(raw || '').trim();
  if (/^(?:CAN|Cancelled)/i.test(token)) {
    return { kind: 'can', raw: token, berth: '' };
  }
  if (/^(?:CNF|Confirmed)/i.test(token)) {
    const bm = token.match(
      /([A-Z]{1,2}\d{1,2})[\s\/,-]+(\d{1,3})(?:[\s\/,-]+(LB|MB|UB|SL|SU|WS))?/i
    );
    const berth = bm
      ? `${bm[1].toUpperCase()}/${bm[2]}${bm[3] ? '/' + bm[3].toUpperCase() : ''}`
      : '';
    return { kind: 'cnf', raw: token, berth };
  }
  if (/^RAC/i.test(token)) {
    return { kind: 'rac', raw: token.replace(/\s+/g, ' ').toUpperCase(), berth: '' };
  }
  return { kind: 'wl', raw: token.replace(/\s+/g, ' ').toUpperCase(), berth: '' };
}
