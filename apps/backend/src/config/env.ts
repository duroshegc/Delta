import { z } from "zod";
import { POWER_HOUR_PATTERN } from "../lib/power-hour";

const envSchema = z.object({
  // Application
  APP_ENV: z
    .enum(["development", "staging", "production"])
    .default("development"),
  PORT: z.string().default("3000").transform(Number),
  API_PUBLIC_URL: z.string().url(),
  /** Comma-separated browser origins (e.g. dashboard dev + production URLs). Merged with API_PUBLIC_URL for CORS in non-development. */
  CORS_ALLOWED_ORIGINS: z
    .string()
    .default("")
    .transform((s) => {
      if (!s.trim()) return [] as string[];
      return s
        .split(",")
        .map((x) => x.trim())
        .filter(Boolean);
    })
    .pipe(z.array(z.string().url())),

  // Database
  MONGODB_URI: z.string().min(1),
  MONGODB_DB_NAME: z.string().default("delta"),

  // Redis
  UPSTASH_REDIS_REST_URL: z.string().url(),
  UPSTASH_REDIS_REST_TOKEN: z.string().min(1),

  // Photos and videos: MEGA S4, or any other S3-compatible storage
  S4_ENDPOINT: z.string().url().optional().or(z.literal("")),
  S4_BUCKET: z.string().optional().or(z.literal("")),
  S4_ACCESS_KEY: z.string().optional().or(z.literal("")),
  S4_SECRET_KEY: z.string().optional().or(z.literal("")),

  // LiveKit
  LIVEKIT_URL: z.string().optional().or(z.literal("")),
  LIVEKIT_API_KEY: z.string().optional().or(z.literal("")),
  LIVEKIT_API_SECRET: z.string().optional().or(z.literal("")),

  // Better Auth
  BETTER_AUTH_SECRET: z.string().min(32),
  BETTER_AUTH_URL: z.string().url(),

  // JWT
  JWT_ACCESS_SECRET: z.string().min(32),
  JWT_REFRESH_SECRET: z.string().min(32),

  /** Scrambles the contacts of members who hide from people they know. Changing it makes them all useless. */
  CONTACT_HASH_SECRET: z.string().min(32),

  // Email (Zoho SMTP)
  SMTP_HOST: z.string().default("smtp.zoho.com"),
  SMTP_PORT: z.string().default("465").transform(Number),
  SMTP_SECURE: z
    .string()
    .default("true")
    .transform((val) => val === "true"),
  SMTP_USER: z.string().email(),
  SMTP_PASSWORD: z.string().min(1),
  SMTP_FROM_NAME: z.string().default("Delta"),
  SMTP_FROM_EMAIL: z.string().email(),
  /** The most emails we send in an hour, all together. */
  EMAIL_HOURLY_LIMIT: z.string().default("150").transform(Number).pipe(z.number().int().positive()),

  // In-App Purchases
  APPLE_IAP_SHARED_SECRET: z.string().optional().or(z.literal("")),
  APPLE_BUNDLE_ID: z.string().default("app.crosswirex.delta"),
  GOOGLE_PLAY_PACKAGE_NAME: z.string().optional().or(z.literal("")),
  GOOGLE_PLAY_SERVICE_ACCOUNT_JSON: z.string().optional().or(z.literal("")),
  IAP_SKIP_PROVIDER_VERIFY: z
    .string()
    .default("false")
    .transform((val) => val === "true"),

  // Push Notifications
  /** JSON of a Firebase service account. Without it nothing is pushed. */
  FCM_SERVICE_ACCOUNT_JSON: z.string().optional().or(z.literal("")),

  /** Apple's push key, to ring iPhones. FCM cannot do that. Line breaks may be written as \n. */
  APNS_KEY: z.string().optional().or(z.literal("")),
  APNS_KEY_ID: z.string().optional().or(z.literal("")),
  APNS_TEAM_ID: z.string().optional().or(z.literal("")),

  // Power Hour
  /** When live calls cost no delts, every day, such as "21:00-22:00". "off" turns it off. */
  POWER_HOUR: z
    .string()
    .default("21:00-22:00")
    .refine((value) => {
      const [start, end] = value.split("-");
      return value === "off" || (POWER_HOUR_PATTERN.test(value) && start !== end);
    }, 'Use "HH:MM-HH:MM" or "off"'),
  /** The clock POWER_HOUR is read from. It follows daylight saving. */
  POWER_HOUR_TIMEZONE: z
    .string()
    .default("America/New_York")
    .refine((timeZone) => {
      try {
        return Boolean(new Intl.DateTimeFormat("en-US", { timeZone }));
      } catch {
        return false;
      }
    }, "Unknown time zone"),

  /** "true" when more than one API server runs: passes events through Redis. */
  EVENT_RELAY: z
    .string()
    .default("false")
    .transform((val) => val === "true"),

  // Logging
  LOG_LEVEL: z
    .enum(["trace", "debug", "info", "warn", "error", "fatal"])
    .default("info"),

  // Rate limits
  /**
   * The header that the proxy in front puts the visitor's address in, such as
   * cf-connecting-ip behind Cloudflare. Anyone can send the other ones.
   */
  CLIENT_IP_HEADER: z.string().optional().or(z.literal("")),
  AUTH_RATE_LIMIT_MAX: z.string().default("20").transform(Number),
  AUTH_RATE_LIMIT_WINDOW_SECONDS: z.string().default("300").transform(Number),
});

export type Env = z.infer<typeof envSchema>;

function loadEnv(): Env {
  try {
    const parsed = envSchema.parse(process.env);
    return parsed;
  } catch (error) {
    if (error instanceof z.ZodError) {
      console.error("❌ Invalid environment variables:");
      error.issues.forEach((issue) => {
        console.error(`  - ${issue.path.join(".")}: ${issue.message}`);
      });
      process.exit(1);
    }
    throw error;
  }
}

export const env = loadEnv();

// Made with Bob
