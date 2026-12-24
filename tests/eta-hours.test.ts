import { describe, expect, it } from "vitest";
import { etaMinutes, haversineKm } from "../src/domain/eta.js";
import { formatHours, minuteOfDayIst, parseHours, takesOrders } from "../src/domain/hours.js";
import { ist } from "./helpers.js";

describe("ETA", () => {
  it("haversine gives real distances", () => {
    expect(haversineKm(12.9716, 77.5946, 19.076, 72.8777)).toBeGreaterThan(830); // Bengaluru-Mumbai ~845 km
    expect(haversineKm(12.9716, 77.5946, 19.076, 72.8777)).toBeLessThan(860);
    expect(haversineKm(10, 10, 10, 10)).toBe(0);
  });

  it("is prep time + travel at the configured speed, rounded up to whole minutes", () => {
    const from = { lat: 12.9, lng: 77.6 };
    const to = { lat: 12.9 + 10 / 111.195, lng: 77.6 }; // 10 km north
    expect(etaMinutes(10, from, to, 20)).toBe(40); // 10 + 10 km / 20 km/h = 10 + 30
    expect(etaMinutes(0, from, from, 20)).toBe(0);
    expect(etaMinutes(12.2, from, from, 20)).toBe(13);
  });
});

describe("opening hours in Asia/Kolkata", () => {
  it("parses windows and converts to IST", () => {
    expect(parseHours("18:00-02:00")).toEqual({ open: 1080, close: 120 });
    expect(minuteOfDayIst(new Date("2026-12-23T06:30:00Z"))).toBe(720); // 12:00 IST
    expect(minuteOfDayIst(new Date("2026-12-23T20:00:00Z"))).toBe(90); // 01:30 IST next day
  });

  const day = { isOpen: true, openMinute: 600, closeMinute: 1380 }; // listed 10:00-23:00
  const night = { isOpen: true, openMinute: 1080, closeMinute: 120 }; // listed 18:00-02:00

  it("is_open alone decides: listed hours never close a restaurant", () => {
    for (const t of ["05:00", "09:59", "12:00", "23:00", "23:30", "01:59", "02:00"]) {
      expect(takesOrders(day), t).toBe(true);
      expect(takesOrders(night), t).toBe(true);
    }
  });

  it("is_open false never takes orders", () => {
    expect(takesOrders({ ...day, isOpen: false })).toBe(false);
  });

  it("listed hours are kept as information, including windows that cross midnight", () => {
    expect(formatHours(day)).toBe("10:00-23:00");
    expect(formatHours(night)).toBe("18:00-02:00");
  });

});
