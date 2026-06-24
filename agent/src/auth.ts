import type { Context } from 'hono';
export function checkKey(c: Context, password: string | undefined): boolean {
  const bearer = (c.req.header('authorization') || '').replace(/^Bearer\s+/i, '');
  const key = bearer || c.req.query('key') || '';
  return !!password && key === password;
}
