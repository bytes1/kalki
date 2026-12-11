import "server-only";
import { z } from "zod";
import { isNetworkScope, type NetworkScope } from "@/lib/cardano/network";

const ttl = (min: number, max: number, fallback: number) =>
  z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().min(min).max(max)).optional().transform((v) => v ?? fallback);

const authEnvironment = z.object({
  APP_ORIGIN: z.string().default("http://localhost:3000"),
  CARDANO_NETWORK: z.custom<NetworkScope>((value) => typeof value === "string" && isNetworkScope(value)).default("preprod"),
  AUTH_CHALLENGE_TTL_SECONDS: ttl(30, 600, 300),
  AUTH_SESSION_TTL_SECONDS: ttl(60, 604800, 604800),
});

export function configuredNetwork(): NetworkScope {
  const scope = process.env.CARDANO_NETWORK ?? "preprod";
  return isNetworkScope(scope) ? scope : "preprod";
}

export function readAuthEnvironment() {
  const config = authEnvironment.parse(process.env);
  const origin = new URL(config.APP_ORIGIN);
  const localHttp = origin.protocol === "http:" &&
    ["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname);
  if (origin.origin !== config.APP_ORIGIN || (!localHttp && origin.protocol !== "https:")) {
    throw new Error("Invalid APP_ORIGIN");
  }
  return {
    origin: origin.origin,
    domain: origin.host,
    secure: !localHttp,
    scope: config.CARDANO_NETWORK,
    challengeTtl: config.AUTH_CHALLENGE_TTL_SECONDS,
    sessionTtl: config.AUTH_SESSION_TTL_SECONDS,
  };
}

export function readDatabaseUrl(): string {
  const value = process.env.DATABASE_URL;
  if (!value) throw new Error("DATABASE_URL is required for wallet authentication");
  const parsed = new URL(value);
  if (!["postgresql:", "postgres:"].includes(parsed.protocol) ||
    !parsed.hostname.endsWith(".neon.tech") ||
    !parsed.hostname.split(".")[0].endsWith("-pooler") ||
    !["require", "verify-full"].includes(parsed.searchParams.get("sslmode") ?? "")) {
    throw new Error("DATABASE_URL must be a pooled Neon connection with TLS");
  }
  parsed.searchParams.set("sslmode", "verify-full");
  return parsed.toString();
}
