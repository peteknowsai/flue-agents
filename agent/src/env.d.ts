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
    WHATSAPP_APP_SECRET: string;
    WHATSAPP_VERIFY_TOKEN: string;
    WHATSAPP_ACCESS_TOKEN: string;
    WHATSAPP_PHONE_NUMBER_ID: string;
    WHATSAPP_BUSINESS_ACCOUNT_ID?: string;
  }
}
