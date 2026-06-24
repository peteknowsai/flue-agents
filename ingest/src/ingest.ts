// ingest/src/ingest.ts
import { createClient } from "@libsql/client";
import { createHash } from "node:crypto";
import { ensureSchema } from "./schema";
import { normalizeFeature, type RawFeature } from "./normalize";
import { upsertAll } from "./store";

const GEOJSON_URL = "https://museums4all.org/mmp/export/geojson/1/";
const sha1 = (s: string) => createHash("sha1").update(s).digest("hex");

async function main(): Promise<void> {
  const url = process.env.TURSO_DATABASE_URL;
  const authToken = process.env.TURSO_AUTH_TOKEN;
  if (!url || !authToken) throw new Error("TURSO_DATABASE_URL / TURSO_AUTH_TOKEN required");

  const c = createClient({ url, authToken });
  await ensureSchema(c);

  const res = await fetch(GEOJSON_URL);
  if (!res.ok) throw new Error(`fetch failed: ${res.status}`);
  const gj = (await res.json()) as { features: RawFeature[] };

  const records = gj.features
    .filter((f) => f.geometry?.type === "Point" && Array.isArray(f.geometry.coordinates))
    .map((f) => normalizeFeature(f, sha1));

  const now = new Date().toISOString();
  const d = await upsertAll(c, records, now);
  await c.execute({
    sql: "INSERT INTO ingest_runs(ran_at, added, changed, removed, total) VALUES (?,?,?,?,?)",
    args: [now, d.added, d.changed, d.removed, d.total],
  });
  console.log(`ingest: +${d.added} ~${d.changed} -${d.removed} (total ${d.total})`);
}

main().catch((e) => { console.error(e); process.exit(1); });
