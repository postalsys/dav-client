import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { buildVTimezone, transitions, wallClockMs } from '../src/index.js';

describe('VTIMEZONE', () => {
    it('finds the DST changes of a zone to the minute', () => {
        const changes = transitions('Europe/Tallinn', Date.UTC(2027, 0, 1), Date.UTC(2028, 0, 1));
        assert.deepEqual(
            changes.map(change => [new Date(change.at).toISOString(), change.from, change.to]),
            [
                ['2027-03-28T01:00:00.000Z', 120, 180],
                ['2027-10-31T01:00:00.000Z', 180, 120]
            ]
        );
        assert.deepEqual(transitions('Asia/Tokyo', Date.UTC(2027, 0, 1), Date.UTC(2028, 0, 1)), []);
    });

    it('writes the offset in force first and one observance per change', () => {
        const text = buildVTimezone('Europe/Tallinn', 2027, 2027);
        assert.match(text, /^BEGIN:VTIMEZONE\r\nTZID:Europe\/Tallinn\r\nBEGIN:STANDARD\r\nDTSTART:19700101T000000\r\nTZOFFSETFROM:\+0200\r\nTZOFFSETTO:\+0200/);
        assert.match(text, /BEGIN:DAYLIGHT\r\nDTSTART:20270328T030000\r\nTZOFFSETFROM:\+0200\r\nTZOFFSETTO:\+0300\r\nEND:DAYLIGHT/);
        assert.match(text, /BEGIN:STANDARD\r\nDTSTART:20271031T040000\r\nTZOFFSETFROM:\+0300\r\nTZOFFSETTO:\+0200/);
        assert.equal(buildVTimezone('Europe/Tallinn', 2027, 2027), text, 'remembered');
        assert.match(buildVTimezone('America/St_Johns', 2027, 2027), /TZOFFSETFROM:-0330/);
        assert.match(buildVTimezone('Australia/Sydney', 2027, 2027), /BEGIN:DAYLIGHT\r\nDTSTART:19700101T000000/, 'a zone that starts the year in summer time');
    });

    it('reads the wall clock of an instant in a zone', () => {
        assert.equal(new Date(wallClockMs(Date.UTC(2027, 6, 1, 12), 'America/New_York')).toISOString(), '2027-07-01T08:00:00.000Z');
    });
});
