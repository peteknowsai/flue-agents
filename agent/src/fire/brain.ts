// The fire agent's storage = its OWN Durable Object's native SQLite. No Turso, no provisioning,
// no registry — every fire watcher IS one DO, and its `files` table holds /LOCATION.json,
// /MEMORY.md, /LAST.json, /REPLY.json and the published /public/index.html. The runtime's native
// file tools (read/write/edit/grep/glob) reach it through the SandboxApi below.
// Adapted from the homezero advisor's brain (Projects/Zero/homezero/flue/src/brain/*).
import { createSandboxSessionEnv, type SandboxApi, type SandboxFactory, type FileStat, type ShellResult } from '@flue/runtime';
import { getCloudflareContext } from '@flue/runtime/cloudflare';

// Cloudflare DO SqlStorage: synchronous `exec(query, ...binds).toArray()`, variadic binds.
export interface Sql {
  exec(query: string, ...bindings: unknown[]): { toArray(): Array<Record<string, unknown>> };
}

// The DO's own SQL handle, resolved inside a model turn (request OR alarm beat).
export function fireSql(): Sql {
  return getCloudflareContext().storage.sql as unknown as Sql;
}

export function ensureFiles(sql: Sql): void {
  sql.exec(`CREATE TABLE IF NOT EXISTS files (path TEXT PRIMARY KEY, content TEXT, updated_at TEXT)`);
}

// --- files-table helpers (the document store) ---
function norm(path: string): string {
  let p = path.trim();
  if (p.startsWith('./')) p = p.slice(2);
  return p.replace(/^\/+/, '').replace(/\/+$/, '');
}
export function readFile(sql: Sql, path: string): string | null {
  const r = sql.exec('SELECT content FROM files WHERE path=?', norm(path)).toArray()[0];
  return r && r.content != null ? String(r.content) : null;
}
export function writeFile(sql: Sql, path: string, content: string): void {
  sql.exec(
    `INSERT INTO files(path,content,updated_at) VALUES (?,?,?)
     ON CONFLICT(path) DO UPDATE SET content=excluded.content, updated_at=excluded.updated_at`,
    norm(path), content, new Date().toISOString(),
  );
}
function listPaths(sql: Sql, prefix?: string): string[] {
  const rows = prefix
    ? sql.exec('SELECT path FROM files WHERE path=? OR path LIKE ? ORDER BY path', prefix, `${prefix}/%`).toArray()
    : sql.exec('SELECT path FROM files ORDER BY path').toArray();
  return rows.map((r) => String(r.path));
}

// --- SandboxApi over the files table (so native read/write/edit/grep/glob work) ---
const enoent = (p: string) => Object.assign(new Error(`ENOENT: no such file, '${p}'`), { code: 'ENOENT' });
const basename = (p: string) => (p.lastIndexOf('/') === -1 ? p : p.slice(p.lastIndexOf('/') + 1));
function globToRe(g: string): RegExp {
  let re = '';
  for (const ch of g) re += ch === '*' ? '[^/]*' : ch === '?' ? '[^/]' : ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^${re}$`);
}
function firstQuoted(cmd: string): string[] {
  const out: string[] = [];
  const re = /'((?:[^'\\]|\\.)*)'/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(cmd)) !== null) out.push(m[1]);
  return out;
}

export function makeFireSandbox(sql: Sql): SandboxApi {
  const read = (p: string): string => {
    const c = readFile(sql, p);
    if (c === null) throw enoent(p);
    return c;
  };
  return {
    async readFile(p) { return read(p); },
    async readFileBuffer(p) { return new TextEncoder().encode(read(p)); },
    async writeFile(p, content) { writeFile(sql, p, typeof content === 'string' ? content : new TextDecoder().decode(content)); },
    async stat(p): Promise<FileStat> {
      const c = readFile(sql, p);
      if (c === null) throw enoent(p);
      return { isFile: true, isDirectory: false, size: new TextEncoder().encode(c).length };
    },
    async readdir(p) {
      const prefix = norm(p);
      const base = prefix ? prefix + '/' : '';
      const kids = new Set<string>();
      for (const full of listPaths(sql, prefix || undefined)) {
        if (prefix && full === prefix) continue;
        if (base && !full.startsWith(base)) continue;
        const rest = base ? full.slice(base.length) : full;
        const slash = rest.indexOf('/');
        kids.add(slash === -1 ? rest : rest.slice(0, slash));
      }
      return [...kids].sort();
    },
    async exists(p) { return readFile(sql, p) !== null; },
    async mkdir() { /* flat namespace */ },
    async rm(p) { sql.exec('DELETE FROM files WHERE path=?', norm(p)); },
    async exec(command): Promise<ShellResult> {
      const t = command.trim();
      if (/^rg\s+--version\b/.test(t)) return { stdout: 'ripgrep (fire sandbox)\n', stderr: '', exitCode: 0 };
      if (/^rg\b/.test(t)) {
        const sep = t.search(/(?:^|\s)--(?:\s|$)/);
        const scope = sep === -1 ? t : t.slice(t.indexOf('--', sep) + 2);
        const pat = firstQuoted(scope)[0] ?? scope.split(/\s+/).find((x) => x && !x.startsWith('-') && x !== 'rg' && x !== '.');
        if (!pat) return { stdout: '', stderr: '', exitCode: 1 };
        const needle = pat.toLowerCase();
        const hits: string[] = [];
        for (const path of listPaths(sql)) {
          (readFile(sql, path) ?? '').split('\n').forEach((line, i) => {
            if (line.toLowerCase().includes(needle)) hits.push(`${path}:${i + 1}:${line}`);
          });
        }
        return hits.length ? { stdout: hits.join('\n') + '\n', stderr: '', exitCode: 0 } : { stdout: '', stderr: '', exitCode: 1 };
      }
      if (/^find\b/.test(t)) {
        const q = firstQuoted(t);
        const glob = q[1] ?? q[0] ?? null;
        const all = listPaths(sql);
        const matched = glob ? all.filter((p) => globToRe(glob).test(basename(p))) : all;
        return { stdout: matched.length ? matched.join('\n') + '\n' : '', stderr: '', exitCode: 0 };
      }
      return { stdout: '', stderr: `shell unsupported in fire sandbox: ${command}`, exitCode: 127 };
    },
  };
}

export function fireFs(): SandboxFactory {
  return { async createSessionEnv() { return createSandboxSessionEnv(makeFireSandbox(fireSql()), '/'); } };
}

// --- pure scheduling rules (unit-tested) ---
export async function slugFor(seed: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(seed));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 12);
}
export function localHour(tz: string, now: Date): number {
  try {
    return Number(new Intl.DateTimeFormat('en-US', { hour: 'numeric', hour12: false, timeZone: tz }).format(now));
  } catch {
    return now.getUTCHours();
  }
}
// Quiet hours: no automatic updates 10pm-8am in the watcher's local time.
export function isQuietHour(tz: string, now: Date): boolean {
  const h = localHour(tz, now);
  return h >= 22 || h < 8;
}
// Manual in-app refresh: at most one per hour.
export function canTrigger(lastISO: string | null, now: Date): boolean {
  if (!lastISO) return true;
  const last = Date.parse(lastISO);
  return Number.isNaN(last) ? true : now.getTime() - last >= 60 * 60 * 1000;
}
