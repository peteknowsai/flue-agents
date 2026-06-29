declare namespace Cloudflare {
  interface Env {
    GEMINI_API_KEY: string;
    ZAI_API_KEY?: string;
    OPENAI_API_KEY?: string;
    GOOGLE_BASE_URL?: string;
    AI_GATEWAY_TOKEN?: string;
    AUTH_PASSWORD: string;
    MUSEUM_MODEL?: string;
    FIRE_MODEL?: string;
    FIRE_WHATSAPP_FROM?: string; // Fire agent's own WhatsApp business number (E.164)
    FIRE_PAGE_BASE?: string; // public base for the informer, default https://fire.cells.md
    PIX_URL?: string; // pix image service, default https://pix.cells.md
    PIX_API_KEY?: string; // pix bearer key (enables the generate_image tool)
    FLUE_FIRE_AGENT: DurableObjectNamespace; // the FlueFireAgent DO namespace (Flue-generated binding)
    MUSEUMS_DB_URL: string;
    MUSEUMS_DB_TOKEN: string;
    TURSO_PLATFORM_TOKEN: string;
    TURSO_ORG: string;
    TURSO_GROUP: string;
    CELL_BASE_DB: string;
    TELNYX_API_KEY: string;
    TELNYX_PUBLIC_KEY: string;
    TELNYX_WHATSAPP_FROM: string;
  }
}
