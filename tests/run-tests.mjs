import assert from 'node:assert/strict';
import { parseWhatsAppEQ } from '../js/parser.js';
import { parsePnrPageText } from '../js/pnr-parser.js';
import { buildCsvString, buildEQWorkbookBytes } from '../js/xlsx-export.js';
import { buildSampleData, hashPin } from '../js/storage.js';

const refDate = new Date(2026, 11, 26); // 26 Dec 2026

const mockContacts = [
  { id: 'c1', name: 'Dr. Anil Sharma', org: 'AIIMS', phone: '9811223344' },
  { id: 'c2', name: 'Vikramaditya Singh', org: 'UP Police', phone: '9415001122' }
];

console.log('Running RailEQ automated tests...\n');

// Test 1: Rich WhatsApp message with PNR, train, date, class, pax, route, passenger, and existing contact
{
  const msg =
    'Sir pls help with EQ. PNR 8241928374, Train 12951 Rajdhani, 28 Dec, 2A, 2 pax, NDLS to MMCT. Passenger: Rajesh Sharma (brother of Dr. Anil Sharma AIIMS)';
  const res = parseWhatsAppEQ(msg, mockContacts, refDate);
  assert.equal(res.pnr, '8241928374');
  assert.equal(res.trainNo, '12951');
  assert.equal(res.journeyDate, '2026-12-28');
  assert.equal(res.travelClass, '2A');
  assert.equal(res.paxCount, 2);
  assert.equal(res.route, 'NDLS → MMCT');
  assert.equal(res.passengerName, 'Rajesh Sharma');
  assert.equal(res.matchedContact?.id, 'c1');
  console.log('✓ Test 1 passed: Rich WhatsApp EQ parsing & contact matching');
}

// Test 2: Multi-line message with DD/MM/YYYY crossing into next year & explicit HQ quota
{
  const msg = 'PNR: 451-239-8765\n12302 Howrah Rajdhani\nDOJ: 02/01/2027\n3AC - 3 berths\nHQ quota req\nContact: +91 9415001122';
  const res = parseWhatsAppEQ(msg, mockContacts, refDate);
  assert.equal(res.pnr, '4512398765');
  assert.equal(res.trainNo, '12302');
  assert.equal(res.journeyDate, '2027-01-02');
  assert.equal(res.travelClass, '3A');
  assert.equal(res.paxCount, 3);
  assert.equal(res.channel, 'HQ Quota');
  assert.equal(res.phone, '9415001122');
  assert.equal(res.matchedContact?.id, 'c2');
  console.log('✓ Test 2 passed: Hyphenated PNR, phone disambiguation, HQ channel, phone match');
}

// Test 3: Minimal 1-liner with Jan date rollover (Dec 26 -> Jan 15 should resolve to 2027)
{
  const msg = '8621459012 22691 15 Jan 1AC 1 pax Bangalore to Delhi';
  const res = parseWhatsAppEQ(msg, mockContacts, refDate);
  assert.equal(res.pnr, '8621459012');
  assert.equal(res.trainNo, '22691');
  assert.equal(res.journeyDate, '2027-01-15');
  assert.equal(res.travelClass, '1A');
  assert.equal(res.paxCount, 1);
  assert.equal(res.route, 'Bangalore → Delhi');
  console.log('✓ Test 3 passed: Minimal 1-liner & year rollover for Jan booking in Dec');
}

// Test 4: Relative Hindi/English date ("tomorrow" / "kal")
{
  const msg = 'Please help tomorrow 12423 2AC 4 passengers PNR 6123456789';
  const res = parseWhatsAppEQ(msg, mockContacts, refDate);
  assert.equal(res.journeyDate, '2026-12-27');
  assert.equal(res.trainNo, '12423');
  assert.equal(res.travelClass, '2A');
  assert.equal(res.paxCount, 4);
  assert.equal(res.pnr, '6123456789');
  console.log('✓ Test 4 passed: Relative date ("tomorrow") & PNR extraction');
}

// Test 5: Genuine multi-sheet XLSX export validation
{
  const sample = buildSampleData();
  const bytes = buildEQWorkbookBytes(sample);
  assert.ok(bytes instanceof Uint8Array && bytes.length > 2000);
  // ZIP local header magic PK\x03\x04
  assert.equal(bytes[0], 0x50);
  assert.equal(bytes[1], 0x4b);
  assert.equal(bytes[2], 0x03);
  assert.equal(bytes[3], 0x04);
  const text = new TextDecoder().decode(bytes);
  assert.ok(text.includes('xl/workbook.xml'));
  assert.ok(text.includes('xl/worksheets/sheet1.xml'));
  assert.ok(text.includes('xl/worksheets/sheet4.xml'));
  assert.ok(text.includes('Dr. Anil Sharma'));
  assert.ok(text.includes('8241928374'));
  assert.ok(text.includes('People Goodwill Bank'));
  console.log(`✓ Test 5 passed: Multi-sheet .xlsx workbook generated (${bytes.length} bytes, 4 sheets verified)`);
}

// Test 6: CSV export with UTF-8 BOM & quoting
{
  const csv = buildCsvString([
    ['Name', 'Notes'],
    ['Dr. Sharma', 'AIIMS, "Cardiology"']
  ]);
  assert.ok(csv.startsWith('\uFEFF'));
  assert.ok(csv.includes('"AIIMS, ""Cardiology"""'));
  console.log('✓ Test 6 passed: CSV UTF-8 BOM and RFC4180 escaping');
}

// Test 7: PIN hashing
{
  const h1 = await hashPin('1234', 'salt_a');
  const h2 = await hashPin('1234', 'salt_a');
  const h3 = await hashPin('1234', 'salt_b');
  const h4 = await hashPin('9999', 'salt_a');
  assert.equal(h1, h2);
  assert.notEqual(h1, h3);
  assert.notEqual(h1, h4);
  console.log('✓ Test 7 passed: Salted PIN hashing');
}

// Test 8: ConfirmTkt PNR parser - All confirmed with berths
{
  const pageText = `
    PNR 8241928374
    12951 Mumbai Rajdhani
    Chart Prepared
    Passenger 1
    Booking Status: RLWL 4
    Current Status: CNF B2 34 LB
    Passenger 2
    Booking Status: RLWL 5
    Current Status: CNF B2 35 MB
  `;
  const res = parsePnrPageText(pageText, '8241928374');
  assert.equal(res.recognized, true);
  assert.equal(res.chartPrepared, true);
  assert.equal(res.suggestedStatus, 'done');
  assert.deepEqual(res.berths, ['B2/34/LB', 'B2/35/MB']);
  console.log('✓ Test 8 passed: ConfirmTkt PNR confirmed + berth extraction');
}

// Test 9: ConfirmTkt PNR parser - Partial confirmation after chart prepared
{
  const pageText = `
    PNR 2748192034
    Chart Prepared
    Passenger 1 | GNWL 12 | CNF/A1/18
    Passenger 2 | GNWL 13 | WL 2
  `;
  const res = parsePnrPageText(pageText, '2748192034');
  assert.equal(res.recognized, true);
  assert.equal(res.suggestedStatus, 'partial');
  assert.equal(res.counts.cnf, 1);
  assert.equal(res.counts.wl, 1);
  console.log('✓ Test 9 passed: ConfirmTkt partial confirmation after charting');
}

// Test 10: ConfirmTkt PNR parser - Still WL before charting (keep pending)
{
  const pageText = `
    PNR 4512398765
    Chart Not Prepared
    Passenger 1
    Booking Status: GNWL 18
    Current Status: GNWL 6
  `;
  const res = parsePnrPageText(pageText, '4512398765');
  assert.equal(res.recognized, true);
  assert.equal(res.chartPrepared, false);
  assert.equal(res.suggestedStatus, 'recommended');
  assert.ok(res.summary.includes('Chart Not Prepared'));
  console.log('✓ Test 10 passed: ConfirmTkt WL before charting keeps pending');
}

// Test 11: ConfirmTkt PNR parser - WL after chart prepared -> Not Done
{
  const pageText = `
    PNR 6491827364
    Chart Prepared
    Passenger 1
    Booking Status: RLWL 9
    Current Status: RLWL 3
  `;
  const res = parsePnrPageText(pageText, '6491827364');
  assert.equal(res.recognized, true);
  assert.equal(res.chartPrepared, true);
  assert.equal(res.suggestedStatus, 'not_done');
  console.log('✓ Test 11 passed: ConfirmTkt WL after charting -> Not Done');
}

// Test 12 (Regression): ConfirmTkt mobile stacked rows (Current Status first, Booking Status second)
// Previously double-counted 1 CNF + 1 WL as Partial!
{
  const pageText = `
    PNR 8241928374
    12951 Mumbai Rajdhani
    Chart Prepared
    S.No
    Current Status
    Booking Status
    1
    CNF B2 34 LB
    RLWL 4
  `;
  const res = parsePnrPageText(pageText, '8241928374');
  assert.equal(res.recognized, true);
  assert.equal(res.counts.cnf, 1);
  assert.equal(res.counts.wl, 0);
  assert.equal(res.suggestedStatus, 'done');
  assert.deepEqual(res.berths, ['B2/34/LB']);
  console.log('✓ Test 12 passed: Mobile stacked Current/Booking Status counts ONLY Current Status (Done, not Partial)');
}

// Test 13 (Regression): ConfirmTkt stacked rows (Booking Status first, Current Status second) for 2 pax
{
  const pageText = `
    PNR 4512398765
    Chart Prepared
    Booking Status
    Current Status
    1
    GNWL 8
    CNF A1 12
    2
    GNWL 9
    CNF A1 14
  `;
  const res = parsePnrPageText(pageText, '4512398765');
  assert.equal(res.recognized, true);
  assert.equal(res.counts.cnf, 2);
  assert.equal(res.counts.wl, 0);
  assert.equal(res.suggestedStatus, 'done');
  console.log('✓ Test 13 passed: Stacked Booking-then-Current 2 pax returns 2 CNF (Done)');
}

// Test 14 (Regression): DOM Current Status array takes strict priority over Booking Status in raw text
{
  const pageText = `
    PNR 8241928374
    Chart Prepared
    Booking Status: RLWL 4
    Current Status: CNF B2 34 LB
  `;
  const res = parsePnrPageText(pageText, '8241928374', ['CNF B2 34 LB']);
  assert.equal(res.recognized, true);
  assert.equal(res.counts.cnf, 1);
  assert.equal(res.counts.wl, 0);
  assert.equal(res.suggestedStatus, 'done');
  console.log('✓ Test 14 passed: DOM currentStatuses ignores Booking Status completely');
}

// Test 15 (Regression): Passenger 1 block with Current Status BEFORE Booking Status
{
  const pageText = `
    PNR 8241928374
    Chart Prepared
    Passenger 1
    Current Status: CNF B2 34
    Booking Status: RLWL 4
  `;
  const res = parsePnrPageText(pageText, '8241928374');
  assert.equal(res.recognized, true);
  assert.equal(res.counts.cnf, 1);
  assert.equal(res.counts.wl, 0);
  assert.equal(res.suggestedStatus, 'done');
  console.log('✓ Test 15 passed: Passenger block with Current before Booking reads Current only');
}

// Test 16 (Regression): Berth-only Current Status cell ("B2, 34, LB") without CNF word
{
  const pageText = `
    PNR 8241928374
    Chart Prepared
    Current Status
    B2, 34, LB
    Booking Status
    RLWL 4
  `;
  const res = parsePnrPageText(pageText, '8241928374', ['B2, 34, LB']);
  assert.equal(res.recognized, true);
  assert.equal(res.counts.cnf, 1);
  assert.equal(res.counts.wl, 0);
  assert.equal(res.suggestedStatus, 'done');
  assert.deepEqual(res.berths, ['B2/34/LB']);
  console.log('✓ Test 16 passed: Berth-only Current Status ("B2, 34, LB") recognized as Done + berth');
}

// Test 17 (Regression): "Confirmed B2 34 LB" and "Confirm B2 34" extract berths cleanly
{
  const r1 = parsePnrPageText('PNR 8241928374\nChart Prepared', '8241928374', ['Confirmed B2 34 LB']);
  assert.equal(r1.suggestedStatus, 'done');
  assert.deepEqual(r1.berths, ['B2/34/LB']);
  const r2 = parsePnrPageText('PNR 8241928374\nChart Prepared', '8241928374', ['Confirm A1 12']);
  assert.equal(r2.suggestedStatus, 'done');
  assert.deepEqual(r2.berths, ['A1/12']);
  console.log('✓ Test 17 passed: Confirmed / Confirm with coach & berth extracted cleanly');
}

// Test 18 (Regression): Stray promo line below stacked table never causes odd-count double counting
{
  const pageText = `
    PNR 8241928374
    Chart Prepared
    Current Status
    Booking Status
    CNF B2 34
    RLWL 4
    Confirmed ticket
  `;
  const res = parsePnrPageText(pageText, '8241928374');
  assert.equal(res.recognized, true);
  assert.equal(res.counts.cnf, 1);
  assert.equal(res.counts.wl, 0);
  assert.equal(res.suggestedStatus, 'done');
  console.log('✓ Test 18 passed: Stray promo line ignored; stacked pairing stays accurate');
}

// Test 19 (Regression): RAC after Chart Prepared -> Partial (boarding guaranteed), not Not Done
{
  const res = parsePnrPageText('PNR 8241928374\nChart Prepared', '8241928374', ['RAC 4']);
  assert.equal(res.recognized, true);
  assert.equal(res.counts.rac, 1);
  assert.equal(res.suggestedStatus, 'partial');
  console.log('✓ Test 19 passed: RAC after Chart Prepared maps to Partial (not rejected Not Done)');
}

// Test 20 (Regression): Premature skeleton page with 0 passenger statuses returns recognized=false
{
  const res = parsePnrPageText('PNR 8241928374\nChart Not Prepared\nLoading passenger details...', '8241928374', []);
  assert.equal(res.recognized, false);
  console.log('✓ Test 20 passed: Skeleton page with 0 passengers rejected so polling continues');
}

// Test 21 (Regression): WhatsApp parser handles DD/MM, 5xxxx trains, lowercase codes, and "adults"
{
  const res = parseWhatsAppEQ('PNR 8241928374 Train 51234 28/12 SL 2 adults ndls to mmct', [], refDate);
  assert.equal(res.trainNo, '51234');
  assert.equal(res.journeyDate, '2026-12-28');
  assert.equal(res.paxCount, 2);
  assert.equal(res.route, 'NDLS → MMCT');
  console.log('✓ Test 21 passed: Short DD/MM date, 5xxxx train, lowercase route, and adults pax');
}

// Test 22 (Regression): XLSX strips illegal XML control characters & includes Notified + Live PNR Status
{
  const bytes = buildEQWorkbookBytes({
    contacts: [{ id: '1', name: 'Test\x00\x0bUser' }],
    eqs: [{ id: 'e1', contactId: '1', pnr: '8241928374', status: 'done', notified: true, liveStatus: '1 CNF (B2/34)', notes: 'Hi\x1fThere' }],
    favorsTaken: []
  });
  const text = new TextDecoder().decode(bytes);
  assert.ok(text.includes('TestUser'));
  assert.ok(text.includes('HiThere'));
  assert.equal(text.includes('Test\x00'), false);
  assert.equal(text.includes('Test\x0b'), false);
  assert.equal(text.includes('Hi\x1f'), false);
  assert.ok(text.includes('Notified'));
  assert.ok(text.includes('Yes'));
  assert.ok(text.includes('Live PNR Status'));
  assert.ok(text.includes('1 CNF (B2/34)'));
  console.log('✓ Test 22 passed: XLSX strips illegal XML control chars & exports Notified + Live PNR Status');
}

// Test 23: Official indianrail.gov.in spaced slash format ("CNF  /B2  /34  /    LB") & Flushed PNR
{
  const res = parsePnrPageText(
    'PNR Number: 8241928374\nCharting Status: CHART PREPARED',
    '8241928374',
    ['CNF  /B2  /34  /    LB', 'CNF  /B2  /35  /   MB']
  );
  assert.equal(res.recognized, true);
  assert.equal(res.counts.cnf, 2);
  assert.equal(res.suggestedStatus, 'done');
  assert.deepEqual(res.berths, ['B2/34/LB', 'B2/35/MB']);

  const flushed = parsePnrPageText('FLUSHED PNR / PNR NOT YET GENERATED', '8241928374', []);
  assert.equal(flushed.recognized, true);
  assert.equal(flushed.invalid, true);
  console.log('✓ Test 23 passed: Official indianrail.gov.in spaced slashes & Flushed PNR handled cleanly');
}

console.log('\nAll 23 automated tests passed!');
