import type { Client } from '@libsql/client';
import type {
  BufferEncoding,
  CpOptions,
  FileContent,
  FsStat,
  IFileSystem,
  MkdirOptions,
  RmOptions,
} from 'just-bash';

// just-bash does not re-export ReadFileOptions / WriteFileOptions / DirentEntry from its
// package root, so we declare structural equivalents locally to keep the signatures matching
// the IFileSystem interface without reaching into the package's deep type subpaths.
type ReadFileOptions = { encoding?: BufferEncoding | null };
type WriteFileOptions = { encoding?: BufferEncoding };
type DirentEntry = { name: string; isFile: boolean; isDirectory: boolean; isSymbolicLink: boolean };

// just-bash IFileSystem over a Turso `files` table.
//
// Strategy: hydrate the full file set into an in-memory Map at create(); serve reads from memory;
// write-through every mutation to Turso (no awaited turn-end hook exists, so we persist on each write).
//
// A files-only model: directories are implicit (derived from path prefixes). Symlinks are unsupported.
// The class `implements IFileSystem` so tsc enforces that every method just-bash's interpreter may
// call against `bash.fs` is present with the real signature.
export class TursoFs implements IFileSystem {
  private files = new Map<string, string>();
  private constructor(private c: Client) {}

  static async create(c: Client): Promise<TursoFs> {
    const fs = new TursoFs(c);
    const res = await c.execute('SELECT path, content FROM files');
    for (const r of res.rows) fs.files.set(String(r.path), String(r.content));
    return fs;
  }

  // Normalize to an absolute, slash-collapsed path. The interpreter resolves
  // relative paths against cwd before calling us, but we defensively normalize.
  private norm(p: string): string {
    const abs = p.startsWith('/') ? p : '/' + p;
    const collapsed = abs.replace(/\/{2,}/g, '/');
    // strip a single trailing slash (but keep root "/")
    return collapsed.length > 1 ? collapsed.replace(/\/$/, '') : collapsed;
  }

  private toText(content: FileContent): string {
    return typeof content === 'string' ? content : new TextDecoder().decode(content);
  }

  private enoent(path: string): never {
    throw Object.assign(new Error(`ENOENT: no such file or directory, ${path}`), { code: 'ENOENT' });
  }

  private async persist(path: string, content: string): Promise<void> {
    await this.c.execute({
      sql: `INSERT INTO files(path,content,updated_at) VALUES (?,?,datetime('now'))
            ON CONFLICT(path) DO UPDATE SET content=excluded.content, updated_at=excluded.updated_at`,
      args: [path, content],
    });
  }

  async readFile(p: string, _options?: ReadFileOptions | BufferEncoding): Promise<string> {
    const path = this.norm(p);
    if (!this.files.has(path)) this.enoent(path);
    return this.files.get(path)!;
  }

  async readFileBuffer(p: string): Promise<Uint8Array> {
    return new TextEncoder().encode(await this.readFile(p));
  }

  async writeFile(p: string, content: FileContent, _options?: WriteFileOptions | BufferEncoding): Promise<void> {
    const path = this.norm(p);
    const s = this.toText(content);
    this.files.set(path, s);
    await this.persist(path, s);
  }

  async appendFile(p: string, content: FileContent, _options?: WriteFileOptions | BufferEncoding): Promise<void> {
    const path = this.norm(p);
    const s = (this.files.get(path) ?? '') + this.toText(content);
    this.files.set(path, s);
    await this.persist(path, s);
  }

  async exists(p: string): Promise<boolean> {
    const path = this.norm(p);
    if (path === '/') return true; // root always exists
    if (this.files.has(path)) return true;
    // a "directory" exists if any file has it as a path prefix
    const dir = path.endsWith('/') ? path : path + '/';
    for (const k of this.files.keys()) if (k.startsWith(dir)) return true;
    return false;
  }

  async stat(p: string): Promise<FsStat> {
    const path = this.norm(p);
    const isFile = this.files.has(path);
    const isDirectory = !isFile && (await this.exists(path));
    if (!isFile && !isDirectory) this.enoent(path);
    return {
      isFile,
      isDirectory,
      isSymbolicLink: false,
      mode: isDirectory ? 0o755 : 0o644,
      size: isFile ? Buffer.byteLength(this.files.get(path)!, 'utf8') : 0,
      mtime: new Date(0),
    };
  }

  async lstat(p: string): Promise<FsStat> {
    return this.stat(p);
  }

  async mkdir(_path: string, _options?: MkdirOptions): Promise<void> {
    // directories are implicit (derived from path prefixes); nothing to persist
  }

  async readdir(p: string): Promise<string[]> {
    const norm = this.norm(p);
    const dir = norm === '/' ? '/' : norm + '/';
    const names = new Set<string>();
    for (const k of this.files.keys()) {
      if (k.startsWith(dir)) {
        const rest = k.slice(dir.length);
        if (rest.length === 0) continue;
        names.add(rest.includes('/') ? rest.slice(0, rest.indexOf('/')) : rest);
      }
    }
    return [...names];
  }

  async readdirWithFileTypes(p: string): Promise<DirentEntry[]> {
    const norm = this.norm(p);
    const dir = norm === '/' ? '/' : norm + '/';
    const names = await this.readdir(p);
    return names.map((name) => {
      const full = dir + name;
      const isFile = this.files.has(full);
      return { name, isFile, isDirectory: !isFile, isSymbolicLink: false };
    });
  }

  async rm(p: string, _options?: RmOptions): Promise<void> {
    const path = this.norm(p);
    const toDelete = [...this.files.keys()].filter((k) => k === path || k.startsWith(path + '/'));
    for (const k of toDelete) {
      this.files.delete(k);
      await this.c.execute({ sql: 'DELETE FROM files WHERE path=?', args: [k] });
    }
  }

  async cp(src: string, dest: string, _options?: CpOptions): Promise<void> {
    const from = this.norm(src);
    const to = this.norm(dest);
    if (this.files.has(from)) {
      await this.writeFile(to, this.files.get(from)!);
      return;
    }
    // recursive directory copy
    const dir = from + '/';
    for (const k of [...this.files.keys()]) {
      if (k.startsWith(dir)) await this.writeFile(to + k.slice(from.length), this.files.get(k)!);
    }
  }

  async mv(src: string, dest: string): Promise<void> {
    await this.cp(src, dest);
    await this.rm(src);
  }

  resolvePath(base: string, path: string): string {
    if (path.startsWith('/')) return this.norm(path);
    const b = base.endsWith('/') ? base : base + '/';
    return this.norm(b + path);
  }

  getAllPaths(): string[] {
    return [...this.files.keys()];
  }

  async chmod(_path: string, _mode: number): Promise<void> {}

  async utimes(_path: string, _atime: Date, _mtime: Date): Promise<void> {}

  async symlink(_target: string, _linkPath: string): Promise<void> {
    throw new Error('symlink not supported');
  }

  async link(_existingPath: string, _newPath: string): Promise<void> {
    throw new Error('link not supported');
  }

  async readlink(_path: string): Promise<string> {
    throw new Error('readlink not supported');
  }

  async realpath(p: string): Promise<string> {
    return this.norm(p);
  }
}
