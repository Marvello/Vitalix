const git = {
  hash: process.env.BUILD_VERSION || "dev",
  date: process.env.BUILD_DATE || new Date().toISOString().split("T")[0],
};

export const config = {
  databaseUrl: process.env.DATABASE_URL,
  port: Number(process.env.PORT || 3000),
  isProd: process.env.NODE_ENV === "production",
  jwtSecret: process.env.JWT_SECRET,
  // Short: the browser (refresh cookie) and the app (AuthedHttp on 401) renew it silently, so a
  // stolen access token dies within the hour; the rotating refresh token is the revocable part.
  accessTtl: process.env.ACCESS_TTL || "1h",
  refreshTtl: process.env.REFRESH_TTL || "30d",
  resetTtlMs: Number(process.env.RESET_TTL_MS || 60 * 60 * 1000),
  inviteTtlMs: Number(process.env.INVITE_TTL_MS || 7 * 24 * 60 * 60 * 1000),
  bcryptRounds: Number(process.env.BCRYPT_ROUNDS || 12),
  mailFrom: process.env.MAIL_FROM || "Vitalix <no-reply@vitalix.local>",
  appBaseUrl: process.env.APP_BASE_URL || "http://localhost:3000",
  smtp: process.env.SMTP_HOST
    ? {
        host: process.env.SMTP_HOST,
        port: Number(process.env.SMTP_PORT || 587),
        user: process.env.SMTP_USER,
        pass: process.env.SMTP_PASS,
      }
    : null,
  zealotEndpoint: process.env.ZEALOT_ENDPOINT || null,
  zealotToken: process.env.ZEALOT_TOKEN || null,
  zealotChannelKey: process.env.ZEALOT_CHANNEL_KEY || null,
  zealotWebhookSecret: process.env.ZEALOT_WEBHOOK_SECRET || null,
  syncCronSecret: process.env.SYNC_CRON_SECRET || null,
  cronSecret: process.env.CRON_SECRET || process.env.SYNC_CRON_SECRET || null,
  // Authentik SSO for the web dashboard; off unless all four are set.
  oidc: {
    issuer: process.env.OIDC_ISSUER || null,
    clientId: process.env.OIDC_CLIENT_ID || null,
    clientSecret: process.env.OIDC_CLIENT_SECRET || null,
    redirectUri: process.env.OIDC_REDIRECT_URI || null,
  },
  firebaseEnabled:!!(process.env.FIREBASE_SERVICE_ACCOUNT_PATH || process.env.FIREBASE_SERVICE_ACCOUNT),
  ai: {
    provider: process.env.AI_PROVIDER || "openai-compatible",
    baseUrl: process.env.AI_BASE_URL || "http://localhost:11434/v1",
    model: process.env.AI_MODEL || "llama3:latest",
    apiKey: process.env.AI_API_KEY || "",
  },
};

config.buildVersion = git.hash;
config.buildDate = git.date;

if (!config.databaseUrl) throw new Error("DATABASE_URL is required");
if (!config.jwtSecret) throw new Error("JWT_SECRET is required");
