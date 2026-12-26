/**
 * ConfirmTkt / Indian Railways PNR Rendered Page Text Parser
 * Uses robust text-pattern extraction (not brittle CSS selectors) to read
 * passenger statuses, coach/berth allocations, and charting status.
 */

export function parsePnrPageText(rawText, expectedPnr = '') {
  const text = String(rawText || '').replace(/\r/g, '\n');
  const compact = text.replace(/[ \t]+/g, ' ');

  if (!compact.trim()) {
    return { recognized: false, reason: 'empty' };
  }

  // Detect invalid / flushed / not found PNR
  if (/\b(?:flushed\s*pnr|invalid\s*pnr|pnr\s*(?:number\s*)?(?:not\s*found|does\s*not\s*exist|expired)|no\s*record\s*found)\b/i.test(compact)) {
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

  const passengers = [];
  const berths = [];

  // Look for structured passenger blocks/lines (ConfirmTkt renders lines like:
  // "Passenger 1" / "1" followed by Booking Status and Current Status, e.g. "CNF B2 34 LB" or "CNF/B2/34/LB" or "RLWL 4")
  const lines = compact
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  // Extract current status tokens carefully.
  // First try passenger-row oriented extraction (most accurate when both Booking & Current status appear)
  const paxRowRegex = /(?:passenger\s*\d+|pax\s*\d+|^\d+\s+)(.{0,120})/i;
  const statusTokenRegex = /\b(CNF(?:[\s\/,-]+[A-Z]{1,2}\d{1,2}[\s\/,-]+\d{1,3}(?:[\s\/,-]+(?:LB|MB|UB|SL|SU|WS|NC|SM))?)?|Confirmed|RAC[\s\/-]*\d*|GNWL[\s\/-]*\d+|RLWL[\s\/-]*\d+|PQWL[\s\/-]*\d+|TQWL[\s\/-]*\d+|WL[\s\/-]*\d+|CAN(?:\/MOD)?|Cancelled)\b/gi;

  // Strategy 1: Find "Current Status" section or paired statuses per passenger row
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^(?:passenger|pax)\s*\d+\b/i.test(line)) {
      // Collect this line and up to 3 following lines, stopping before the next Passenger header
      const blockLines = [line];
      for (let j = i + 1; j < Math.min(lines.length, i + 4); j++) {
        if (/^(?:passenger|pax)\s*\d+\b/i.test(lines[j])) break;
        blockLines.push(lines[j]);
      }
      const windowText = blockLines.join(' | ');
      const tokens = [...windowText.matchAll(statusTokenRegex)].map((m) => m[1].trim());
      if (tokens.length > 0) {
        let chosen = tokens[tokens.length - 1];
        const currMatch = windowText.match(/current\s*status[^a-zA-Z0-9]*(CNF[^\s|]*(?:[\s\/,-]+[A-Z]{1,2}\d{1,2}[\s\/,-]+\d{1,3}(?:[\s\/,-]+(?:LB|MB|UB|SL|SU|WS|NC|SM))?)?|Confirmed|RAC[\s\/-]*\d*|GNWL[\s\/-]*\d+|RLWL[\s\/-]*\d+|PQWL[\s\/-]*\d+|TQWL[\s\/-]*\d+|WL[\s\/-]*\d+|CAN(?:\/MOD)?|Cancelled)/i);
        if (currMatch) {
          chosen = currMatch[1].trim();
        }
        passengers.push(classifyStatusToken(chosen));
      }
    }
  }

  // Strategy 2: Fallback if page didn't use "Passenger 1" labels (e.g., tabular "Booking Status | Current Status")
  if (passengers.length === 0) {
    for (const line of lines) {
      // Skip marketing / prediction / FAQ / tip lines
      if (/\b(?:chances|probability|prediction|guarantee|refund|free cancellation|alternates|train ticket|book now|confirmtkt)\b/i.test(line)) {
        continue;
      }
      const tokens = [...line.matchAll(statusTokenRegex)].map((m) => m[1].trim());
      if (tokens.length >= 2) {
        // Typically [BookingStatus, CurrentStatus] on the same row
        passengers.push(classifyStatusToken(tokens[tokens.length - 1]));
      } else if (tokens.length === 1 && /current\s*status|^\s*(?:CNF|RAC|WL|GNWL|RLWL|PQWL|TQWL|CAN)/i.test(line)) {
        passengers.push(classifyStatusToken(tokens[0]));
      }
    }
  }

  // Extract coach/berth details from passenger tokens or nearby CNF patterns
  for (const p of passengers) {
    if (p.berth) berths.push(p.berth);
  }
  if (berths.length === 0) {
    const berthMatches = [...compact.matchAll(/\bCNF[\s\/,-]+([A-Z]{1,2}\d{1,2})[\s\/,-]+(\d{1,3})(?:[\s\/,-]+(LB|MB|UB|SL|SU|WS))?\b/gi)];
    for (const bm of berthMatches) {
      berths.push(`${bm[1].toUpperCase()}/${bm[2]}${bm[3] ? '/' + bm[3].toUpperCase() : ''}`);
    }
  }

  // Must have either at least one passenger status OR an explicit chart status alongside the PNR
  const hasPnrContext = !expectedPnr || compact.replace(/\D/g, '').includes(expectedPnr.replace(/\D/g, ''));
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

function classifyStatusToken(raw) {
  const token = String(raw || '').trim();
  if (/^(?:CAN|Cancelled)/i.test(token)) {
    return { kind: 'can', raw: token, berth: '' };
  }
  if (/^(?:CNF|Confirmed)/i.test(token)) {
    const bm = token.match(/([A-Z]{1,2}\d{1,2})[\s\/,-]+(\d{1,3})(?:[\s\/,-]+(LB|MB|UB|SL|SU|WS))?/i);
    const berth = bm ? `${bm[1].toUpperCase()}/${bm[2]}${bm[3] ? '/' + bm[3].toUpperCase() : ''}` : '';
    return { kind: 'cnf', raw: token, berth };
  }
  if (/^RAC/i.test(token)) {
    return { kind: 'rac', raw: token.replace(/\s+/g, ' ').toUpperCase(), berth: '' };
  }
  return { kind: 'wl', raw: token.replace(/\s+/g, ' ').toUpperCase(), berth: '' };
}
