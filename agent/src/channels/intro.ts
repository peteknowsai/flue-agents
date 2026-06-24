export interface IntroTemplatePayload {
  messaging_product: 'whatsapp';
  to: string;
  type: 'template';
  template: {
    name: 'museum_bot_intro';
    language: { code: 'en_US' };
    components: { type: 'body'; parameters: { type: 'text'; text: string }[] }[];
  };
}

// Normalize a phone to WhatsApp's wire format: digits only, no '+', no spaces/punctuation.
export function normalizeMsisdn(phone: string): string {
  return phone.replace(/[^0-9]/g, '');
}

export function buildIntroTemplatePayload(to: string, name: string): IntroTemplatePayload {
  return {
    messaging_product: 'whatsapp',
    to: normalizeMsisdn(to),
    type: 'template',
    template: {
      name: 'museum_bot_intro',
      language: { code: 'en_US' },
      components: [{ type: 'body', parameters: [{ type: 'text', text: name.trim() || 'there' }] }],
    },
  };
}
