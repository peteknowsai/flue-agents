// ingest/test/store.test.ts
import { describe, it, expect, beforeEach } from "vitest";
import { createClient, type Client } from "@libsql/client";
import { ensureSchema } from "../src/schema";
import { upsertAll, countActive, getById } from "../src/store";
import type { MuseumRecord } from "../src/normalize";

function rec(over: Partial<MuseumRecord> = {}): MuseumRecord {
  return {
    id: 1, name: "Arizona Science Center", rawAddress: "600 E Washington St",
    street: "600 E Washington St", city: "Phoenix", county: "Maricopa",
    state: "Arizona", zip: "85004", country: "USA",
    lat: 33.44867, lon: -112.066639,
    website: "https://www.azscience.org/", phone: "602-716-2000",
    sourceHash: "h1", ...over,
  };
}

describe("upsertAll", () => {
  let c: Client;
  beforeEach(async () => { c = createClient({ url: ":memory:" }); await ensureSchema(c); });

  it("inserts new records", async () => {
    const d = await upsertAll(c, [rec({ id: 1 }), rec({ id: 2 })], "2026-06-23T00:00:00Z");
    expect(d.added).toBe(2);
    expect(await countActive(c)).toBe(2);
  });

  it("counts a changed row as changed, not added", async () => {
    await upsertAll(c, [rec({ id: 1, sourceHash: "h1" })], "2026-06-23T00:00:00Z");
    const d = await upsertAll(c, [rec({ id: 1, sourceHash: "h2", phone: "555" })], "2026-06-24T00:00:00Z");
    expect(d).toMatchObject({ added: 0, changed: 1, removed: 0 });
    expect((await getById(c, 1))!.phone).toBe("555");
  });

  it("soft-deletes a vanished row", async () => {
    await upsertAll(c, [rec({ id: 1 }), rec({ id: 2 })], "2026-06-23T00:00:00Z");
    const d = await upsertAll(c, [rec({ id: 1 })], "2026-06-24T00:00:00Z");
    expect(d.removed).toBe(1);
    expect(await countActive(c)).toBe(1);          // id 2 hidden
    const r = await c.execute("SELECT removed_at FROM museums WHERE id=2");
    expect(r.rows[0].removed_at).toBe("2026-06-24T00:00:00Z");
  });

  it("preserves first_seen across re-runs", async () => {
    await upsertAll(c, [rec({ id: 1 })], "2026-06-23T00:00:00Z");
    await upsertAll(c, [rec({ id: 1, sourceHash: "h2" })], "2026-06-24T00:00:00Z");
    const r = await c.execute("SELECT first_seen, last_seen FROM museums WHERE id=1");
    expect(r.rows[0].first_seen).toBe("2026-06-23T00:00:00Z");
    expect(r.rows[0].last_seen).toBe("2026-06-24T00:00:00Z");
  });

  it("resurrects a soft-deleted row when it reappears", async () => {
    await upsertAll(c, [rec({ id: 1 })], "2026-06-23T00:00:00Z");
    await upsertAll(c, [], "2026-06-24T00:00:00Z");          // empty run soft-deletes id 1
    expect(await countActive(c)).toBe(0);
    const d = await upsertAll(c, [rec({ id: 1 })], "2026-06-25T00:00:00Z"); // re-add
    expect(await countActive(c)).toBe(1);
    const r = await c.execute("SELECT removed_at FROM museums WHERE id=1");
    expect(r.rows[0].removed_at).toBeNull();
    expect(d.removed).toBe(0);
  });

  it("getById returns a camelCase MuseumRecord, not the raw row", async () => {
    await upsertAll(c, [rec({ id: 1, rawAddress: "600 E Washington St", sourceHash: "h1" })],
      "2026-06-23T00:00:00Z");
    const got = (await getById(c, 1))!;
    expect(got.sourceHash).toBe("h1");
    expect(got.rawAddress).toBe("600 E Washington St");
  });
});
