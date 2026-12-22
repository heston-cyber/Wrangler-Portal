// WP Meetings (M2): the list's groups, what a meeting's time reads as, and what the people box takes.
import { describe, expect, test } from "vitest";
import { groups, invitable, only, peopleText, personKey, readPeople, rowWhen, whenText, type MeetingRow } from "../src/lib/meetingList";

const today = "2026-12-22";
const m = (id: string, date: string, x: Partial<MeetingRow> = {}): MeetingRow => ({ _id: id, title: id, snippet: "", private: false, mine: true, by: "H", updatedAt: 0, files: 0, people: [], onCalendar: false, eventRemoved: false, client: null, project: null, date, endDate: date, start: "14:00", end: "15:00", ...x });

describe("WP Meetings: the page's list", () => {
  test("ML-T1 today (with one still running from before), coming up, past; empty groups don't show", () => {
    const d = { today, upcoming: [m("trip", "2026-12-20", { endDate: "2026-12-23" }), m("a", today), m("b", "2026-12-24", { private: true })], past: [m("c", "2026-12-19")] };
    expect(groups(d, "all").map((g) => [g.label, g.meetings.map((x) => x._id)])).toEqual([["Today", ["trip", "a"]], ["Coming up", ["b"]], ["Past", ["c"]]]);
    expect(groups(d, "private").map((g) => [g.label, g.meetings.map((x) => x._id)])).toEqual([["Coming up", ["b"]]]);
    expect(groups(d, "team").map((g) => g.label)).toEqual(["Today", "Past"]);
    expect(only(d.upcoming, "private").map((x) => x._id)).toEqual(["b"]);
  });
  test("ML-T2 when it is, in full and short", () => {
    expect(whenText(m("a", today), today)).toBe("Tue Dec 22 · 2:00 PM – 3:00 PM");
    expect(whenText(m("a", today, { start: null, end: null }), today)).toBe("Tue Dec 22 · All day");
    expect(whenText(m("a", today, { endDate: "2027-01-02", start: null, end: null }), today)).toBe("Tue Dec 22 – Sat Jan 2, 2027");
    expect(rowWhen(m("a", today), today)).toBe("2 PM");
    expect(rowWhen(m("a", today), today, true)).toBe("Today, 2 PM");
    expect(rowWhen(m("a", "2026-12-24", { start: "09:30" }), today)).toBe("Thu Dec 24, 9:30 AM");
    expect(rowWhen(m("a", "2025-12-24", { start: null, end: null }), today)).toBe("Wed Dec 24, 2025");
  });
  test("ML-T3 the people box: names, addresses, and what a mail app copies", () => {
    expect(readPeople('Dana Lee, maya@example.com;\n"Tom Reed" <tom@example.com>, ,')).toEqual([{ name: "Dana Lee" }, { name: "maya@example.com" }, { name: "Tom Reed", email: "tom@example.com" }]);
    expect(invitable(readPeople("Dana, maya@example.com, Tom <tom@example.com>"))).toBe(2);
    expect(personKey({ name: "Maya@Example.com" })).toBe(personKey({ name: "Maya", email: "maya@example.com" }));
    expect(peopleText([{ name: "A" }, { name: "B" }, { name: "C" }])).toBe("A, B, C");
    expect(peopleText([{ name: "A" }, { name: "B" }, { name: "C" }, { name: "D" }])).toBe("A, B and 2 more");
  });
});
