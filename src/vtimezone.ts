// A VTIMEZONE (RFC 5545 3.6.5) for an IANA zone, built from the zone data Node already carries in
// Intl. A CalDAV event written in a zone has to carry the zone's definition: a recurring meeting
// written in UTC instead would move by an hour across every DST change. The transitions are found
// by scanning the offset day by day and narrowing each change down to the minute, and written as
// one observance per transition over the years asked for.

const DAY = 86400000;
const MINUTE = 60000;

const FORMATTERS = new Map<string, Intl.DateTimeFormat>();

function formatterFor(zone: string): Intl.DateTimeFormat {
    let formatter = FORMATTERS.get(zone);
    if (!formatter) {
        formatter = new Intl.DateTimeFormat('en-US', {
            timeZone: zone,
            hourCycle: 'h23',
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit'
        });
        FORMATTERS.set(zone, formatter);
    }
    return formatter;
}

/** The wall clock of an instant in a zone, as milliseconds since the epoch read as if UTC */
export function wallClockMs(instantMs: number, zone: string): number {
    const parts: Record<string, string> = {};
    for (const part of formatterFor(zone).formatToParts(new Date(instantMs))) {
        parts[part.type] = part.value;
    }
    return Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute), Number(parts.second));
}

function offsetMinutes(ms: number, zone: string): number {
    return Math.round((wallClockMs(ms, zone) - ms) / MINUTE);
}

function formatOffset(minutes: number): string {
    const sign = minutes < 0 ? '-' : '+';
    const abs = Math.abs(minutes);
    return `${sign}${String(Math.floor(abs / 60)).padStart(2, '0')}${String(abs % 60).padStart(2, '0')}`;
}

/** The local wall time of a transition, as an observance DTSTART: in the time it switches from */
function localStamp(ms: number, offset: number): string {
    return new Date(ms + offset * MINUTE).toISOString().replace(/[-:]/g, '').slice(0, 15);
}

export interface Transition {
    at: number;
    from: number;
    to: number;
}

/** The offset changes of a zone between two instants */
export function transitions(zone: string, startMs: number, endMs: number): Transition[] {
    const out: Transition[] = [];
    let previous = offsetMinutes(startMs, zone);
    for (let day = startMs + DAY; day <= endMs; day += DAY) {
        const current = offsetMinutes(day, zone);
        if (current === previous) {
            continue;
        }
        let low = day - DAY;
        let high = day;
        while (high - low > MINUTE) {
            const mid = low + Math.floor((high - low) / 2 / MINUTE) * MINUTE;
            if (offsetMinutes(mid, zone) === previous) {
                low = mid;
            } else {
                high = mid;
            }
        }
        out.push({ at: high, from: previous, to: current });
        previous = current;
    }
    return out;
}

function buildUncached(zone: string, fromYear: number, toYear: number): string {
    const startMs = Date.UTC(fromYear, 0, 1);
    const changes = transitions(zone, startMs, Date.UTC(toYear + 1, 0, 1));
    const lines = ['BEGIN:VTIMEZONE', `TZID:${zone}`];

    // the offset in force before the first change of the range, so earlier times resolve too
    const initial = offsetMinutes(startMs, zone);
    const first = changes[0];
    const initialType = first && first.to > first.from ? 'STANDARD' : first ? 'DAYLIGHT' : 'STANDARD';
    lines.push(
        `BEGIN:${initialType}`,
        'DTSTART:19700101T000000',
        `TZOFFSETFROM:${formatOffset(initial)}`,
        `TZOFFSETTO:${formatOffset(initial)}`,
        `END:${initialType}`
    );

    for (const change of changes) {
        // the larger offset of a pair is summer time
        const type = change.to > change.from ? 'DAYLIGHT' : 'STANDARD';
        lines.push(
            `BEGIN:${type}`,
            `DTSTART:${localStamp(change.at, change.from)}`,
            `TZOFFSETFROM:${formatOffset(change.from)}`,
            `TZOFFSETTO:${formatOffset(change.to)}`,
            `END:${type}`
        );
    }

    lines.push('END:VTIMEZONE');
    return lines.join('\r\n');
}

const BUILT = new Map<string, string>();

/**
 * A VTIMEZONE component as iCalendar text, for the years asked for. Remembered per zone and years:
 * scanning seven years of offsets is a few thousand Intl calls
 */
export function buildVTimezone(zone: string, fromYear: number, toYear: number): string {
    const key = `${zone}/${fromYear}/${toYear}`;
    let text = BUILT.get(key);
    if (text === undefined) {
        text = buildUncached(zone, fromYear, toYear);
        BUILT.set(key, text);
    }
    return text;
}
