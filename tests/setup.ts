// Deterministic test environment. Tests never touch the development database.
process.env.APP_URL = "http://localhost:3000";
process.env.SESSION_SECRET = "test-session-secret-0123456789abcdef0123456789";
process.env.ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? "postgresql://aether:aether@localhost:5432/aether_test";
process.env.GOOGLE_CLIENT_ID = "test-client-id";
process.env.GOOGLE_CLIENT_SECRET = "test-client-secret";
process.env.EMAIL_PROVIDER = "mock";
delete process.env.REDIS_URL;
