import { existsSync } from "node:fs";
import { loadEnvFile } from "node:process";
import { fileURLToPath } from "node:url";
import { defineConfig } from "drizzle-kit";

const envPath = fileURLToPath(new URL(".env.local", import.meta.url));
if (existsSync(envPath)) loadEnvFile(envPath);

function migrationUrl() {
  const value = process.env.DATABASE_URL_UNPOOLED;
  if (!value) return undefined;

  const url = new URL(value);
  if (!["postgresql:", "postgres:"].includes(url.protocol) ||
    !url.hostname.endsWith(".neon.tech") ||
    url.hostname.split(".")[0].endsWith("-pooler") ||
    !["require", "verify-full"].includes(url.searchParams.get("sslmode") ?? "")) {
    throw new Error("DATABASE_URL_UNPOOLED must be a direct Neon connection with TLS");
  }
  url.searchParams.set("sslmode", "verify-full");
  return url.toString();
}

const url = migrationUrl();
export default defineConfig({
  dialect: "postgresql",
  schema: "./db/schema.ts",
  out: "./db/migrations",
  ...(url ? { dbCredentials: { url } } : {}),
  strict: true,
});
