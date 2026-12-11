// RFC 8785 JSON for the protocol's I-JSON subset. Numbers are safe integers.
function string(value: string): string {
  if (!value.isWellFormed()) throw new TypeError("Invalid Unicode in signed data");
  return JSON.stringify(value);
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "string") return string(value);
  if (typeof value === "number" && Number.isSafeInteger(value)) return JSON.stringify(value);
  if (Array.isArray(value)) {
    return "[" + Array.from(value, canonicalJson).join(",") + "]";
  }
  if (typeof value === "object" && value !== null && Object.getPrototypeOf(value) === Object.prototype) {
    const object = value as Record<string, unknown>;
    return "{" + Object.keys(object).sort().map((key) => string(key) + ":" + canonicalJson(object[key])).join(",") + "}";
  }
  throw new TypeError("Unsupported value in signed data");
}

export function canonicalBytes(value: unknown) {
  return new TextEncoder().encode(canonicalJson(value));
}
