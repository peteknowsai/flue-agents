declare namespace Cloudflare {
  interface Env {
    GEMINI_API_KEY: string;
    ZAI_API_KEY?: string;
    OPENAI_API_KEY?: string;
    GOOGLE_BASE_URL?: string;
    AI_GATEWAY_TOKEN?: string;
    AUTH_PASSWORD: string;
    MUSEUM_MODEL?: string;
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
