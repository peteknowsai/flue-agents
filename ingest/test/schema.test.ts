import { describe, it, expect, beforeEach } from "vitest";
import { createClient, type Client } from "@libsql/client";
import { ensureSchema } from "../src/schema";

describe("ensureSchema", () => {
  let c: Client;
  beforeEach(() => { c = createClient({ url: ":memory:" }); });

  it("creates the museums table", async () => {
    await ensureSchema(c);
    const r = await c.execute(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='museums'");
    expect(r.rows.length).toBe(1);
  });

  it("is idempotent (safe to run twice)", async () => {
    await ensureSchema(c);
    await ensureSchema(c); // must not throw
    const r = await c.execute("SELECT count(*) AS n FROM museums");
    expect(Number(r.rows[0].n)).toBe(0);
  });
});
