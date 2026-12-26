import assert from 'node:assert/strict';
import { parseWhatsAppEQ } from '../js/parser.js';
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

console.log('\nAll 7 automated tests passed!');
