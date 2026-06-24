import { describe, it, expect, beforeEach } from 'vitest';
import { createClient, type Client } from '@libsql/client';
import { ensureFilesSchema } from '../src/fs/agentDb';
import { TursoFs } from '../src/fs/tursoFs';

describe('TursoFs (write-through, hydrated)', () => {
  let c: Client;
  beforeEach(async () => { c = createClient({ url: ':memory:' }); await ensureFilesSchema(c); });

  it('hydrates existing files from the table', async () => {
    await c.execute({ sql: `INSERT INTO files(path,content,updated_at) VALUES ('/VISITOR.md','likes science',?)`, args: ['t'] });
    const fs = await TursoFs.create(c);
    expect(await fs.exists('/VISITOR.md')).toBe(true);
    expect(await fs.readFile('/VISITOR.md')).toBe('likes science');
  });

  it('writeFile persists write-through to the table', async () => {
    const fs = await TursoFs.create(c);
    await fs.writeFile('/JOURNAL.md', 'visited AZ Science Center');
    const row = await c.execute({ sql: `SELECT content FROM files WHERE path='/JOURNAL.md'`, args: [] });
    expect(row.rows[0].content).toBe('visited AZ Science Center');
    // and a fresh hydrate sees it
    const fs2 = await TursoFs.create(c);
    expect(await fs2.readFile('/JOURNAL.md')).toBe('visited AZ Science Center');
  });

  it('appendFile, exists, readdir, rm behave', async () => {
    const fs = await TursoFs.create(c);
    await fs.writeFile('/a.md', 'x');
    await fs.appendFile('/a.md', 'y');
    expect(await fs.readFile('/a.md')).toBe('xy');
    expect((await fs.readdir('/')).sort()).toContain('a.md');
    await fs.rm('/a.md');
    expect(await fs.exists('/a.md')).toBe(false);
    const row = await c.execute({ sql: `SELECT count(*) n FROM files WHERE path='/a.md'`, args: [] });
    expect(Number(row.rows[0].n)).toBe(0);
  });

  it('getAllPaths returns stored paths (for glob)', async () => {
    const fs = await TursoFs.create(c);
    await fs.writeFile('/x/one.md', '1'); await fs.writeFile('/x/two.md', '2');
    expect(fs.getAllPaths().sort()).toEqual(['/x/one.md', '/x/two.md']);
  });
});
