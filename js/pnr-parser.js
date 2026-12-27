/**
 * ConfirmTkt / Indian Railways PNR Status Parser
 * Strictly extracts ONLY Current Status (never Booking Status) so waitlisted
 * tickets that confirm are never double-counted as Partial.
 */

const STATUS_TOKEN_REGEX =
  /\b((?:CNF|Confirmed|Confirm)(?:[\s\/,-]+[A-Z]{1,2}\d{1,2}[\s\/,-]+\d{1,3}(?:[\s\/,-]+(?:LB|MB|UB|SL|SU|WS|NC|SM))?)?|RAC[\s\/-]*\d*|GNWL[\s\/-]*\d+|RLWL[\s\/-]*\d+|PQWL[\s\/-]*\d+|TQWL[\s\/-]*\d+|WL[\s\/-]*\d+|CAN(?:\/MOD)?|Cancelled)\b/gi;

const BERTH_ONLY_REGEX =
  /\b([A-Z]{1,2}\d{1,2})[\s,\/-]+(\d{1,3})(?:[\s,\/-]+(LB|MB|UB|SL|SU|WS|NC|SM))?\b/i;

const MARKETING_LINE_REGEX =
  /\b(?:chances|probability|prediction|guarantee|refund|free cancellation|alternates|train ticket|book now|confirmtkt|download app|trip guarantee|travel guarantee|faq|what is|how to|confirmed ticket)\b/i;

export function parsePnrPageText(rawText, expectedPnr = '', domCurrentStatuses = []) {
  const text = String(rawText || '').replace(/\r/g, '\n');
  // Normalize IndianRail spaced slash formatting like "CNF  /B2  /34  /   LB" -> "CNF/B2/34/LB"
  const compact = text.replace(/[ \t]+/g, ' ').replace(/\s*\/\s*/g, '/');

  if (!compact.trim() && (!Array.isArray(domCurrentStatuses) || domCurrentStatuses.length === 0)) {
    return { recognized: false, reason: 'empty' };
  }

  // Detect invalid / flushed / not found PNR
  if (
    /\b(?:flushed\s*pnr|invalid\s*pnr|pnr\s*(?:number\s*)?(?:not\s*found|does\s*not\s*exist|expired|not\s*yet\s*generated)|no\s*record\s*found)\b/i.test(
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
      const cleaned = String(rawItem || '').replace(/\s+/g, ' ').replace(/\s*\/\s*/g, '/').trim();
      if (!cleaned) continue;
      const match = cleaned.match(STATUS_TOKEN_REGEX);
      if (match && match.length > 0) {
        passengers.push(classifyStatusToken(match[0], cleaned));
      } else {
        // Handle confirmed cells rendered purely as coach/berth ("B2, 34, LB" or "B2/34/LB")
        const berthOnly = cleaned.match(BERTH_ONLY_REGEX);
        if (berthOnly) {
          const berth = formatBerth(berthOnly[1], berthOnly[2], berthOnly[3]);
          passengers.push({ kind: 'cnf', raw: `CNF ${berth}`, berth });
        }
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
        /\b(?:CNF|Confirmed|Confirm)[\s\/,-]+([A-Z]{1,2}\d{1,2})[\s\/,-]+(\d{1,3})(?:[\s\/,-]+(LB|MB|UB|SL|SU|WS|NC|SM))?\b/gi
      )
    ];
    for (const bm of berthMatches) {
      berths.push(formatBerth(bm[1], bm[2], bm[3]));
    }
  }

  // Require at least 1 passenger status so premature skeleton pages never false-trigger
  if (passengers.length === 0) {
    return { recognized: false, reason: 'no_passengers_yet' };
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
  } else if (chartPrepared === true && (counts.cnf > 0 || counts.rac > 0) && (counts.wl > 0 || counts.rac > 0)) {
    // Mix of CNF+WL, CNF+RAC, or RAC after charting (RAC guarantees boarding/seat, not rejected WL)
    suggestedStatus = 'partial';
  } else if (counts.cnf === 0 && counts.rac === 0 && counts.wl > 0 && chartPrepared === true) {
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

function formatBerth(coach, num, pref) {
  return `${String(coach).toUpperCase()}/${num}${pref ? '/' + String(pref).toUpperCase() : ''}`;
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
    currentFirst: false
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

      const currSectionMatch = windowText.match(/current\s*status\s*[:|-]?\s*([^|]+)/i);
      if (currSectionMatch) {
        const seg = currSectionMatch[1].trim();
        const currTok = seg.match(STATUS_TOKEN_REGEX);
        if (currTok && currTok.length) {
          passengers.push(classifyStatusToken(currTok[0], seg));
          continue;
        }
        const berthOnly = seg.match(BERTH_ONLY_REGEX);
        if (berthOnly) {
          const berth = formatBerth(berthOnly[1], berthOnly[2], berthOnly[3]);
          passengers.push({ kind: 'cnf', raw: `CNF ${berth}`, berth });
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

  // Strategy B: Explicit "Current Status: <token>" lines (ignoring "Booking Status" lines)
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^current\s*status\b/i.test(line)) {
      const rest = line.replace(/^current\s*status\s*[:|-]?/i, '').trim();
      const inlineTok = rest.match(STATUS_TOKEN_REGEX);
      if (inlineTok && inlineTok.length) {
        passengers.push(classifyStatusToken(inlineTok[0], rest));
      } else if (rest && BERTH_ONLY_REGEX.test(rest)) {
        const bm = rest.match(BERTH_ONLY_REGEX);
        const berth = formatBerth(bm[1], bm[2], bm[3]);
        passengers.push({ kind: 'cnf', raw: `CNF ${berth}`, berth });
      } else if (i + 1 < lines.length && !/^booking\s*status\b/i.test(lines[i + 1])) {
        const nextLine = lines[i + 1];
        if (!MARKETING_LINE_REGEX.test(nextLine)) {
          const nextTok = nextLine.match(STATUS_TOKEN_REGEX);
          if (nextTok && nextTok.length) {
            passengers.push(classifyStatusToken(nextTok[0], nextLine));
          } else if (BERTH_ONLY_REGEX.test(nextLine)) {
            const bm = nextLine.match(BERTH_ONLY_REGEX);
            const berth = formatBerth(bm[1], bm[2], bm[3]);
            passengers.push({ kind: 'cnf', raw: `CNF ${berth}`, berth });
          }
        }
      }
    }
  }
  if (passengers.length > 0) return passengers;

  // Strategy C: Tabular layout starting after Booking Status / Current Status headers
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
    if (/^(?:faq|frequently\s+asked|disclaimer|train\s+schedule|about\s+pnr|live\s+train)/i.test(line)) {
      break;
    }

    const tokens = [...line.matchAll(STATUS_TOKEN_REGEX)].map((m) => m[1].trim());
    if (tokens.length >= 2) {
      passengers.push(classifyStatusToken(currentFirst ? tokens[0] : tokens[tokens.length - 1]));
    } else if (
      tokens.length === 1 &&
      /^(?:CNF|Confirmed|Confirm|RAC|GNWL|RLWL|PQWL|TQWL|WL|CAN|Cancelled)\b/i.test(line)
    ) {
      standaloneTokens.push(tokens[0]);
    } else if (
      hasBothHeaders &&
      currentFirst &&
      standaloneTokens.length % 2 === 0 &&
      /^[A-Z]{1,2}\d{1,2}[\s,\/-]+\d{1,3}(?:[\s,\/-]+(?:LB|MB|UB|SL|SU|WS|NC|SM))?$/i.test(line)
    ) {
      // Coach/berth-only Current Status cell on its own line
      standaloneTokens.push(`CNF ${line}`);
    }
  }

  if (passengers.length > 0) return passengers;

  // Pair consecutive [Current, Booking] or [Booking, Current] tokens safely,
  // dropping any trailing odd stray banner token instead of falling back to un-paired double counting!
  if (standaloneTokens.length > 0) {
    if (hasBothHeaders && standaloneTokens.length >= 2) {
      const pairEnd = standaloneTokens.length - (standaloneTokens.length % 2);
      for (let i = 0; i < pairEnd; i += 2) {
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

function classifyStatusToken(raw, fullCell = '') {
  const token = String(raw || '').trim();
  const context = String(fullCell || token).trim();
  if (/^(?:CAN|Cancelled)/i.test(token)) {
    return { kind: 'can', raw: token, berth: '' };
  }
  if (/^(?:CNF|Confirmed|Confirm)/i.test(token)) {
    const bm = context.match(BERTH_ONLY_REGEX);
    const berth = bm ? formatBerth(bm[1], bm[2], bm[3]) : '';
    return { kind: 'cnf', raw: token, berth };
  }
  if (/^RAC/i.test(token)) {
    return { kind: 'rac', raw: token.replace(/\s+/g, ' ').toUpperCase(), berth: '' };
  }
  return { kind: 'wl', raw: token.replace(/\s+/g, ' ').toUpperCase(), berth: '' };
}
