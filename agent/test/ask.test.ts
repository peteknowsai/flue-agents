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
});
