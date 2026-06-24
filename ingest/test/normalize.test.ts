// ingest/test/normalize.test.ts
import { describe, it, expect } from "vitest";
import {
  normalizeFeature, parseAddress, extractWebsite, extractPhone, type RawFeature,
} from "../src/normalize";

const id = (s: string) => s; // identity "hash" for deterministic tests

describe("extractWebsite", () => {
  it("plain URL popup", () => {
    expect(extractWebsite("<p>https://www.azscience.org/</p>"))
      .toBe("https://www.azscience.org/");
  });
  it("href inside an embedded blockquote", () => {
    expect(extractWebsite('<blockquote><p><a href="https://www.ideamuseum.org/">Home</a></p></blockquote>'))
      .toBe("https://www.ideamuseum.org/");
  });
  it("null when no link", () => { expect(extractWebsite("<p>call us</p>")).toBeNull(); });
});

describe("extractPhone", () => {
  it("pulls a US phone out of HTML", () => {
    expect(extractPhone('<p><span data-sheets-root="1">602-716-2000</span></p>'))
      .toBe("602-716-2000");
  });
  it("null when absent", () => { expect(extractPhone("<p>hello</p>")).toBeNull(); });
});

describe("parseAddress", () => {
  it("full geocoded form -> components", () => {
    const a = parseAddress(
      "Arizona Science Center, 600, East Washington Street, Phoenix, Maricopa, Arizona, 85004, USA");
    expect(a.city).toBe("Phoenix");
    expect(a.state).toBe("Arizona");
    expect(a.zip).toBe("85004");
    expect(a.country).toBe("USA");
  });
  it("bare street -> street only, rest null", () => {
    const a = parseAddress("53 N Macdonald");
    expect(a.street).toBe("53 N Macdonald");
    expect(a.city).toBeNull();
    expect(a.zip).toBeNull();
  });
  it("undefined -> all null", () => {
    expect(parseAddress(undefined).street).toBeNull();
  });
});

describe("normalizeFeature", () => {
  const feature: RawFeature = {
    geometry: { type: "Point", coordinates: [-112.066639, 33.44867] },
    properties: {
      id: "1", name: "Arizona Science Center",
      address: "Arizona Science Center, 600, East Washington Street, Phoenix, Maricopa, Arizona, 85004, USA",
      popup: '<p>https://www.azscience.org/</p>\n<p><span data-sheets-root="1">602-716-2000</span></p>\n',
    },
  };
  it("maps coordinates (lon,lat) -> lat,lon", () => {
    const m = normalizeFeature(feature, id);
    expect(m.lat).toBe(33.44867);
    expect(m.lon).toBe(-112.066639);
  });
  it("captures name, website, phone, raw address, numeric id", () => {
    const m = normalizeFeature(feature, id);
    expect(m.id).toBe(1);
    expect(m.name).toBe("Arizona Science Center");
    expect(m.website).toBe("https://www.azscience.org/");
    expect(m.phone).toBe("602-716-2000");
    expect(m.rawAddress).toContain("Phoenix");
    expect(m.city).toBe("Phoenix");
  });
  it("sourceHash changes when a tracked field changes", () => {
    const a = normalizeFeature(feature, id);
    const moved: RawFeature = { ...feature, geometry: { type: "Point", coordinates: [-112.1, 33.5] } };
    const b = normalizeFeature(moved, id);
    expect(a.sourceHash).not.toBe(b.sourceHash);
  });
});
