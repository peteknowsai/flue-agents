import { describe, it, expect } from 'vitest';
import { buildIntroTemplatePayload } from '../src/intro-template';

describe('buildIntroTemplatePayload', () => {
  it('builds a WhatsApp template message with the name as body param {{1}}', () => {
    const p = buildIntroTemplatePayload('+1 707 720 8844', 'Melayna');
    expect(p.messaging_product).toBe('whatsapp');
    expect(p.to).toBe('17077208844');                 // normalized: digits only
    expect(p.type).toBe('template');
    expect(p.template.name).toBe('museum_bot_intro');
    expect(p.template.language.code).toBe('en_US');
    expect(p.template.components[0]).toEqual({
      type: 'body',
      parameters: [{ type: 'text', text: 'Melayna' }],
    });
  });
  it('defaults a blank name to "there"', () => {
    expect(buildIntroTemplatePayload('17077208844', '').template.components[0].parameters[0].text).toBe('there');
  });
});
