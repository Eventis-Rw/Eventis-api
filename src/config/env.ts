import { z } from "zod";
const optionalUrl = z.preprocess(
  (v) => (typeof v === "string" && v.trim() === "" ? undefined : v),
  z.url().optional(),
);

const optionalString = z.preprocess(
  (v) => (typeof v === "string" && v.trim() === "" ? undefined : v),
  z.string().optional(),
);

const envSchema = z
  .object({
    NODE_ENV: z
      .enum(["development", "test", "staging", "production"])
      .default("development"),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    LOG_LEVEL: z
      .enum(["fatal", "error", "warn", "info", "debug", "trace"])
      .default("info"),

    DATABASE_URL: z.string().startsWith("postgres"),
    DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),

    REDIS_URL: z.string().startsWith("redis"),

    JWT_ACCESS_SECRET: z.string().min(32),
    JWT_REFRESH_SECRET: z.string().min(32),
    JWT_ACCESS_TTL_SECONDS: z.coerce
      .number()
      .int()
      .min(60)
      .max(3600)
      .default(900),
    JWT_REFRESH_TTL_SECONDS: z.coerce
      .number()
      .int()
      .min(3600)
      .max(60 * 60 * 24 * 90)
      .default(60 * 60 * 24 * 30),

    TICKET_SIGNING_PRIVATE_KEY: z.string().min(1),
    TICKET_SIGNING_PUBLIC_KEY: z.string().min(1),
    TICKET_SIGNING_KEY_VERSION: z.coerce.number().int().min(1).default(1),

    STORAGE_ENDPOINT: z.url(),
    STORAGE_BUCKET: z.string().min(1),
    STORAGE_ACCESS_KEY_ID: z.string().min(1),
    STORAGE_SECRET_ACCESS_KEY: z.string().min(1),
    CLOUDINARY_CLOUD_NAME: optionalString,
    CLOUDINARY_API_KEY: optionalString,
    CLOUDINARY_API_SECRET: optionalString,
    EXPO_ACCESS_TOKEN: optionalString,
    MOBILE_APP_SCHEME: z
      .string()
      .regex(/^[a-z][a-z0-9+.-]*$/i)
      .default("mobile"),

    PAYMENT_PROVIDER: z.enum(["fake", "aggregator", "manual"]).default("fake"),
    PAYMENT_PROVIDER_BASE_URL: optionalUrl,
    PAYMENT_PROVIDER_API_KEY: optionalString,
    PAYMENT_WEBHOOK_SECRET: optionalString,

    /**
     * Paypack app 1/2 (https://docs.paypack.rw) — Live coins (cash-in purchases AND
     * cash-out withdrawals share this one application). Required together whenever
     * LIVE_COINS_PURCHASE_ENABLED=true or LIVE_WITHDRAWALS_ENABLED=true; see
     * docs/guides/paypack-integration.md. Do not reuse these for subscriptions below —
     * that is a separate, isolated Paypack application on purpose: disabling/rotating one
     * integration can never affect the other.
     */
    PAYPACK_CLIENT_ID: optionalString,
    PAYPACK_CLIENT_SECRET: optionalString,
    PAYPACK_BASE_URL: z.url().default("https://payments.paypack.rw/api"),
    PAYPACK_WEBHOOK_SECRET: optionalString,
    /** Sent as X-Webhook-Mode on every Paypack call. Paypack's docs do not state that
     * "development" avoids moving real money — treat every call as live regardless. */
    PAYPACK_WEBHOOK_MODE: z.enum(["development", "production"]).default("development"),

    /**
     * Paypack app 2/2 — automatic Organiser/FindLove subscription payments. A SEPARATE
     * application/credential set from Live coins above (own client id/secret, own webhook
     * secret, own webhook URL: POST /v1/payments/webhook/paypack). Required together
     * whenever SUBSCRIPTION_PAYPACK_ENABLED=true; see docs/guides/paypack-subscriptions.md.
     * Whether automatic payment is actually offered to a given service (Organiser/FindLove)
     * is a separate, admin-editable PaymentModeConfig row — this only gates whether the
     * integration can be switched on at all.
     */
    SUBSCRIPTION_PAYPACK_ENABLED: z
      .enum(["true", "false"])
      .default("false")
      .transform((value) => value === "true"),
    PAYPACK_SUBSCRIPTIONS_CLIENT_ID: optionalString,
    PAYPACK_SUBSCRIPTIONS_CLIENT_SECRET: optionalString,
    PAYPACK_SUBSCRIPTIONS_BASE_URL: z.url().default("https://payments.paypack.rw/api"),
    PAYPACK_SUBSCRIPTIONS_WEBHOOK_SECRET: optionalString,
    PAYPACK_SUBSCRIPTIONS_WEBHOOK_MODE: z.enum(["development", "production"]).default("development"),

    /** `fake` for local/tests; `africas_talking` for SMS; `whatsapp_meta` for Meta WhatsApp Cloud API; `whatsapp_with_sms_fallback` for WhatsApp primary with AT SMS fallback. */
    SMS_PROVIDER: z
      .enum([
        "fake",
        "africas_talking",
        "whatsapp_meta",
        "whatsapp_with_sms_fallback",
      ])
      .default("fake"),
    AT_USERNAME: optionalString,
    AT_API_KEY: optionalString,

    AT_ENV: z.preprocess(
      (value) =>
        typeof value === "string" && value.trim() === "" ? undefined : value,
      z.enum(["sandbox", "production"]).optional(),
    ),
    AT_SENDER_ID: optionalString,
    /** @deprecated Prefer AT_API_KEY. Kept so older .env files still boot. */
    SMS_API_KEY: optionalString,

    /** Meta WhatsApp Cloud API credentials for OTP verification. */
    META_WHATSAPP_TOKEN: optionalString,
    META_WHATSAPP_PHONE_NUMBER_ID: optionalString,
    META_WHATSAPP_TEMPLATE_NAME: z.string().min(1).default("eventis_otp_code"),
    META_WHATSAPP_TEMPLATE_LANG: z.string().min(1).default("en_US"),
    META_WHATSAPP_API_VERSION: z.string().min(1).default("v21.0"),

    /** Optional public STUN hosts and coturn shared-secret credentials for calls. */
    CALL_STUN_URLS: optionalString,
    CALL_TURN_URLS: optionalString,
    CALL_TURN_SHARED_SECRET: optionalString,

    LIVEKIT_URL: z.string().startsWith("wss://").optional(),
    LIVEKIT_API_KEY: optionalString,
    LIVEKIT_API_SECRET: optionalString,
    SENTRY_DSN: optionalString,
    GOOGLE_AUTH_CLIENT_IDS: optionalString,
    APPLE_AUTH_CLIENT_IDS: optionalString,
    AUTH_EMAIL_FROM: optionalString,
    /** Base URL of the admin console; used to build the public "request to reopen my account" link sent by email. */
    ADMIN_CONSOLE_URL: optionalUrl,
    /** Public base URL of this API (used to build signed PDF ticket download links in emails). */
    PUBLIC_API_URL: optionalUrl,
    /** Public base URL of the Eventis web app (used to build /scanner/login & /scanner/accept-invite links in staff invite emails). */
    WEB_APP_URL: optionalUrl,

    /** `fake` for local/tests (logs instead of sending); `brevo` for real email via Brevo. */
    EMAIL_PROVIDER: z.enum(["fake", "brevo", "disabled"]).default("fake"),
    BREVO_API_KEY: optionalString,
    BREVO_SENDER_EMAIL: optionalString,
    BREVO_SENDER_NAME: optionalString,

    /**
     * DEV ONLY. Marks every FindLove age verification VERIFIED as soon as it is
     * submitted, so the flow can be tested without an admin reviewer.
     */
    FINDLOVE_AGE_AUTO_APPROVE: z
      .enum(["true", "false"])
      .default("false")
      .transform((value) => value === "true"),

    /**
     * DEV ONLY. Grants an eligible member (age-verified) a default FindLove
     * membership the first time one is needed, instead of requiring a real
     * payment, so discover/connections/chat can be tested end to end.
     */
    FINDLOVE_MEMBERSHIP_AUTO_APPROVE: z
      .enum(["true", "false"])
      .default("false")
      .transform((value) => value === "true"),

    /** Evie, the support assistant. Without a key she only offers the support contacts. */
    OPENROUTER_API_KEY: optionalString,
    ASSISTANT_MODEL: z.string().min(1).default("anthropic/claude-haiku-5.5"),
    /** Tried by OpenRouter when the main model is down. Unset: no other model is used. */
    ASSISTANT_FALLBACK_MODEL: optionalString,
    /** Spending cap: AI replies allowed in any 24 hours, across all users. */
    ASSISTANT_DAILY_MESSAGE_LIMIT: z.coerce.number().int().min(0).default(2000),

    /** Gates the Live coins checkout route. Off until a real payment flow ships. */
    LIVE_COINS_PURCHASE_ENABLED: z
      .enum(["true", "false"])
      .default("false")
      .transform((value) => value === "true"),

    /** Hours a user must wait after a rejected go-live request before requesting again. */
    LIVE_HOST_REQUEST_COOLDOWN_HOURS: z.coerce.number().int().min(0).default(24),

    /**
     * When true (default), every active signed-in user can host Live (audio & video)
     * immediately unless an admin explicitly revoked their host access. Set to "false"
     * to require verified-organisation / 500-views / admin-approved eligibility.
     */
    LIVE_OPEN_ACCESS: z
      .enum(["true", "false"])
      .default("true")
      .transform((value) => value === "true"),

    /**
     * Gates creator cash-out (Paypack cash-out). Off until an admin-approval flow has been
     * tested; see docs/guides/paypack-integration.md §4.
     */
    LIVE_WITHDRAWALS_ENABLED: z
      .enum(["true", "false"])
      .default("false")
      .transform((value) => value === "true"),

    /**
     * Seed value only for the admin-editable payout-rate setting (see
     * LiveWithdrawalSettings.payoutRateMinor) — changing this after the settings row
     * exists has no effect; use the admin dashboard instead (it re-prices every coin
     * every user currently holds the moment it's saved, so it's deliberately not an
     * env var anymore).
     */
    LIVE_COIN_PAYOUT_RATE_MINOR: z.coerce.number().int().min(0).default(100),

    /**
     * Seed value only for the admin-editable minimum-withdrawal setting (see
     * LiveWithdrawalSettings) — changing this after the settings row exists has no
     * effect; use the admin dashboard instead.
     */
    WITHDRAWAL_MIN_MINOR: z.coerce.number().int().min(0).default(5000),

    /**
     * How old a still-pending coin purchase must be before the automatic
     * reconciliation sweep (worker.ts) will re-check it against Paypack — kept
     * longer than the mobile app's own ~2-minute payment-status poll window so the
     * sweep only picks up purchases that poll genuinely missed (a closed app, a
     * failed webhook), not ones already being handled.
     */
    LIVE_COINS_RECONCILIATION_STALE_AFTER_MINUTES: z.coerce.number().int().min(1).default(5),

    /** How often the automatic reconciliation sweep runs. */
    LIVE_COINS_RECONCILIATION_INTERVAL_MINUTES: z.coerce.number().int().min(1).default(15),

    /** Same as LIVE_COINS_RECONCILIATION_STALE_AFTER_MINUTES, but for the subscriptions
     * Paypack app's PaymentIntent sweep (FindLove + Organiser automatic payments). */
    PAYMENTS_RECONCILIATION_STALE_AFTER_MINUTES: z.coerce.number().int().min(1).default(5),

    /** How often the subscriptions-payments automatic reconciliation sweep runs. */
    PAYMENTS_RECONCILIATION_INTERVAL_MINUTES: z.coerce.number().int().min(1).default(15),

    /**
     * Centralized Platform Monitoring & Telegram Notification System.
     * Monitoring never blocks platform requests; Telegram alerts activate automatically
     * once TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID are provided.
     */
    MONITORING_ENABLED: z
      .enum(["true", "false"])
      .default("true")
      .transform((value) => value === "true"),
    TELEGRAM_BOT_TOKEN: optionalString,
    TELEGRAM_CHAT_ID: optionalString,
    /** Comma-separated Telegram chat IDs allowed to invoke bot commands. Defaults to TELEGRAM_CHAT_ID. */
    TELEGRAM_ALLOWED_CHAT_IDS: optionalString,
    /** Secret token verified via X-Telegram-Bot-Api-Secret-Token on the Telegram webhook endpoint. */
    TELEGRAM_WEBHOOK_SECRET: optionalString,
    /** When true, the worker polls Telegram getUpdates so bot commands work without exposing a webhook. */
    TELEGRAM_POLLING_ENABLED: z
      .enum(["true", "false"])
      .default("false")
      .transform((value) => value === "true"),
    /** Periodic platform health & synthetic endpoint check interval (seconds). */
    MONITORING_CHECK_INTERVAL_SECONDS: z.coerce.number().int().min(15).max(3600).default(60),
    /** Morning daily report schedule (hour 0..23, minute 0..59) in MONITORING_TIMEZONE. */
    MONITORING_DAILY_REPORT_HOUR: z.coerce.number().int().min(0).max(23).default(7),
    MONITORING_DAILY_REPORT_MINUTE: z.coerce.number().int().min(0).max(59).default(0),
    MONITORING_TIMEZONE: z.string().min(1).default("Africa/Kigali"),
    /** Latency threshold (ms) above which an endpoint is flagged as slow. */
    MONITORING_SLOW_RESPONSE_MS: z.coerce.number().int().min(200).max(60000).default(2500),
    /** 5xx error-rate percentage thresholds over the rolling 5-minute window. */
    MONITORING_ERROR_RATE_WARNING_PCT: z.coerce.number().min(0.5).max(100).default(5),
    MONITORING_ERROR_RATE_CRITICAL_PCT: z.coerce.number().min(1).max(100).default(15),
    /** Minimum minutes between repeat Telegram notifications for the same open incident. */
    MONITORING_ALERT_COOLDOWN_MINUTES: z.coerce.number().int().min(1).max(1440).default(15),
    /** Retention window (days) for historical monitoring tables. */
    MONITORING_RETENTION_DAYS: z.coerce.number().int().min(1).max(365).default(30),
    /** Optional comma-separated frontend/external URLs to monitor (e.g. https://eventis.today,https://admin.eventis.today). */
    MONITORING_FRONTEND_URLS: optionalString,
  })
  .refine(
    (e) => !(e.FINDLOVE_AGE_AUTO_APPROVE && e.NODE_ENV === "production"),
    {
      message: "FINDLOVE_AGE_AUTO_APPROVE must not be enabled in production",
      path: ["FINDLOVE_AGE_AUTO_APPROVE"],
    },
  )
  .refine(
    (e) => !(e.FINDLOVE_MEMBERSHIP_AUTO_APPROVE && e.NODE_ENV === "production"),
    {
      message:
        "FINDLOVE_MEMBERSHIP_AUTO_APPROVE must not be enabled in production",
      path: ["FINDLOVE_MEMBERSHIP_AUTO_APPROVE"],
    },
  )

  .refine((e) => e.NODE_ENV !== "production" || e.PAYMENT_PROVIDER !== "fake", {
    message: 'PAYMENT_PROVIDER must not be "fake" in production',
    path: ["PAYMENT_PROVIDER"],
  })
  .refine(
    (e) =>
      e.PAYMENT_PROVIDER !== "aggregator" || Boolean(e.PAYMENT_WEBHOOK_SECRET),
    {
      message:
        "PAYMENT_WEBHOOK_SECRET is required when using a real payment provider",
      path: ["PAYMENT_WEBHOOK_SECRET"],
    },
  )
  .refine(
    (e) =>
      !e.LIVE_COINS_PURCHASE_ENABLED ||
      Boolean(e.PAYPACK_CLIENT_ID && e.PAYPACK_CLIENT_SECRET && e.PAYPACK_WEBHOOK_SECRET),
    {
      message:
        "PAYPACK_CLIENT_ID, PAYPACK_CLIENT_SECRET and PAYPACK_WEBHOOK_SECRET are required when LIVE_COINS_PURCHASE_ENABLED=true",
      path: ["PAYPACK_CLIENT_ID"],
    },
  )
  .refine(
    (e) =>
      !e.LIVE_WITHDRAWALS_ENABLED ||
      Boolean(e.PAYPACK_CLIENT_ID && e.PAYPACK_CLIENT_SECRET && e.PAYPACK_WEBHOOK_SECRET),
    {
      message:
        "PAYPACK_CLIENT_ID, PAYPACK_CLIENT_SECRET and PAYPACK_WEBHOOK_SECRET are required when LIVE_WITHDRAWALS_ENABLED=true",
      path: ["PAYPACK_CLIENT_ID"],
    },
  )
  .refine(
    (e) => e.NODE_ENV !== "production" || e.PAYPACK_WEBHOOK_MODE === "production",
    {
      message: 'PAYPACK_WEBHOOK_MODE must be "production" in production',
      path: ["PAYPACK_WEBHOOK_MODE"],
    },
  )
  .refine(
    (e) =>
      !e.SUBSCRIPTION_PAYPACK_ENABLED ||
      Boolean(
        e.PAYPACK_SUBSCRIPTIONS_CLIENT_ID &&
          e.PAYPACK_SUBSCRIPTIONS_CLIENT_SECRET &&
          e.PAYPACK_SUBSCRIPTIONS_WEBHOOK_SECRET,
      ),
    {
      message:
        "PAYPACK_SUBSCRIPTIONS_CLIENT_ID, PAYPACK_SUBSCRIPTIONS_CLIENT_SECRET and PAYPACK_SUBSCRIPTIONS_WEBHOOK_SECRET are required when SUBSCRIPTION_PAYPACK_ENABLED=true",
      path: ["PAYPACK_SUBSCRIPTIONS_CLIENT_ID"],
    },
  )
  .refine(
    (e) =>
      e.NODE_ENV !== "production" || e.PAYPACK_SUBSCRIPTIONS_WEBHOOK_MODE === "production",
    {
      message: 'PAYPACK_SUBSCRIPTIONS_WEBHOOK_MODE must be "production" in production',
      path: ["PAYPACK_SUBSCRIPTIONS_WEBHOOK_MODE"],
    },
  )
  .refine(
    (e) =>
      Boolean(e.CLOUDINARY_CLOUD_NAME) === Boolean(e.CLOUDINARY_API_KEY) &&
      Boolean(e.CLOUDINARY_API_KEY) === Boolean(e.CLOUDINARY_API_SECRET),
    {
      message:
        "CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, and CLOUDINARY_API_SECRET must be configured together",
      path: ["CLOUDINARY_CLOUD_NAME"],
    },
  )
  .refine((e) => e.NODE_ENV !== "production" || e.SMS_PROVIDER !== "fake", {
    message: 'SMS_PROVIDER must not be "fake" in production',
    path: ["SMS_PROVIDER"],
  })
  .refine(
    (e) =>
      (e.SMS_PROVIDER !== "africas_talking" &&
        e.SMS_PROVIDER !== "whatsapp_with_sms_fallback") ||
      Boolean(e.AT_USERNAME),
    {
      message:
        "AT_USERNAME is required when SMS_PROVIDER uses Africa's Talking",
      path: ["AT_USERNAME"],
    },
  )
  .refine(
    (e) =>
      (e.SMS_PROVIDER !== "africas_talking" &&
        e.SMS_PROVIDER !== "whatsapp_with_sms_fallback") ||
      Boolean(e.AT_API_KEY || e.SMS_API_KEY),
    {
      message:
        "AT_API_KEY is required when SMS_PROVIDER uses Africa's Talking",
      path: ["AT_API_KEY"],
    },
  )
  .refine(
    (e) =>
      (e.SMS_PROVIDER !== "whatsapp_meta" &&
        e.SMS_PROVIDER !== "whatsapp_with_sms_fallback") ||
      Boolean(e.META_WHATSAPP_TOKEN),
    {
      message:
        "META_WHATSAPP_TOKEN is required when SMS_PROVIDER uses Meta WhatsApp",
      path: ["META_WHATSAPP_TOKEN"],
    },
  )
  .refine(
    (e) =>
      (e.SMS_PROVIDER !== "whatsapp_meta" &&
        e.SMS_PROVIDER !== "whatsapp_with_sms_fallback") ||
      Boolean(e.META_WHATSAPP_PHONE_NUMBER_ID),
    {
      message:
        "META_WHATSAPP_PHONE_NUMBER_ID is required when SMS_PROVIDER uses Meta WhatsApp",
      path: ["META_WHATSAPP_PHONE_NUMBER_ID"],
    },
  )
  .refine((e) => e.NODE_ENV !== "production" || e.EMAIL_PROVIDER !== "fake", {
    message: 'EMAIL_PROVIDER must not be "fake" in production',
    path: ["EMAIL_PROVIDER"],
  })
  .refine((e) => e.EMAIL_PROVIDER !== "brevo" || Boolean(e.BREVO_API_KEY), {
    message: "BREVO_API_KEY is required when EMAIL_PROVIDER=brevo",
    path: ["BREVO_API_KEY"],
  })
  .refine(
    (e) => e.EMAIL_PROVIDER !== "brevo" || Boolean(e.BREVO_SENDER_EMAIL),
    {
      message: "BREVO_SENDER_EMAIL is required when EMAIL_PROVIDER=brevo",
      path: ["BREVO_SENDER_EMAIL"],
    },
  );

export type Env = z.infer<typeof envSchema>;

export function loadEnv(
  source: Record<string, string | undefined> = process.env,
): Env {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `  ${i.path.join(".") || "(root)"}: ${i.message}`)
      .join("\n");
    throw new Error(`Invalid environment configuration:\n${issues}`);
  }
  return parsed.data;
}

export const ENV = Symbol("ENV");
