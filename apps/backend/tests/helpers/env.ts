process.env.MATCHING_BASELINE = "off";
process.env.APP_ENV ||= "development";
process.env.API_PUBLIC_URL ||= "http://localhost:3000";
process.env.CORS_ALLOWED_ORIGINS ||= "";
process.env.MONGODB_URI ||= "mongodb://localhost:27017";
process.env.MONGODB_DB_NAME ||= "delta_test";
process.env.UPSTASH_REDIS_REST_URL ||= "https://example.com";
process.env.UPSTASH_REDIS_REST_TOKEN ||= "test-token";
process.env.BETTER_AUTH_SECRET ||= "12345678901234567890123456789012";
process.env.BETTER_AUTH_URL ||= "http://localhost:3000";
process.env.JWT_ACCESS_SECRET ||= "12345678901234567890123456789012";
process.env.JWT_REFRESH_SECRET ||= "12345678901234567890123456789012";
process.env.CONTACT_HASH_SECRET ||= "12345678901234567890123456789012";
process.env.SMTP_USER ||= "test@example.com";
process.env.SMTP_PASSWORD ||= "password";
process.env.SMTP_FROM_EMAIL ||= "test@example.com";
process.env.IAP_SKIP_PROVIDER_VERIFY ||= "true";
// Off, or the results would depend on the time of day. Tests pass their own.
process.env.POWER_HOUR ||= "off";
process.env.JOIN_TIMEOUT_SECONDS ||= "20";
process.env.APPLE_IAP_SHARED_SECRET ||= "test-apple-secret";

// Made with Bob
