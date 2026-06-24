import { describe, it, expect } from 'vitest';
import { accumulateSse } from '../src/ask';

describe('accumulateSse', () => {
  it('concatenates text_delta events and stops at agent_end', () => {
    const lines = [
      'data: [{"type":"text_delta","text":"Found "}]',
      'data: [{"type":"text_delta","delta":"3 museums"}]',
      'data: [{"type":"agent_end"}]',
      'data: [{"type":"text_delta","text":"IGNORED AFTER END"}]',
    ].join('\n\n');
    expect(accumulateSse(lines)).toBe('Found 3 museums');
  });
  it('surfaces an error message if present', () => {
    const lines = 'data: [{"message":{"errorMessage":"boom"}}]';
    expect(accumulateSse(lines)).toContain('boom');
  });
  it('surfaces a run_end terminal error event', () => {
    const lines = [
      'data: [{"type":"text_delta","text":"partial "}]',
      'data: [{"type":"run_end","isError":true,"error":{"name":"Error","message":"kaboom"}}]',
    ].join('\n\n');
    const r = accumulateSse(lines);
    expect(r).toContain('kaboom');
    expect(r).toContain('agent error');
  });
  it('returns accumulated text on a non-error run_end', () => {
    const lines = [
      'data: [{"type":"text_delta","text":"Found 2 museums"}]',
      'data: [{"type":"run_end","isError":false,"result":null}]',
    ].join('\n\n');
    expect(accumulateSse(lines)).toBe('Found 2 museums');
  });
});
