/**
 * Stable cross-language JSON: sorted keys, compact separators, normalized
 * numbers. Mirrors the Python SDK's canonical_json semantics.
 */

function compareCodePoints(left: string, right: string): number {
  const a = Array.from(left);
  const b = Array.from(right);
  const length = Math.min(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    const ac = (a[index] as string).codePointAt(0) as number;
    const bc = (b[index] as string).codePointAt(0) as number;
    if (ac !== bc) return ac - bc;
  }
  return a.length - b.length;
}

/** Normalize floats the way Python's canonical_data does: integral -> integer, -0 -> 0. */
export function canonicalizeNumbers(value: unknown): unknown {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new Error("Canonical JSON does not permit non-finite numbers");
    }
    if (value === 0) return 0;
    if (Number.isInteger(value)) return value;
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeNumbers(item));
  }
  if (value !== null && typeof value === "object") {
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (item === undefined || typeof item === "function" || typeof item === "symbol") continue;
      result[key] = canonicalizeNumbers(item);
    }
    return result;
  }
  if (typeof value === "bigint") {
    return value;
  }
  return value;
}

function serialize(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new Error("Canonical JSON does not permit non-finite numbers");
    }
    // JSON.stringify already prints integral doubles without a decimal point and
    // normalizes -0 to 0; canonicalizeNumbers guarantees integral floats here.
    return JSON.stringify(value);
  }
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "string") return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? "null" : serialize(item))).join(",")}]`;
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record)
      .filter((key) => {
        const item = record[key];
        return item !== undefined && typeof item !== "function" && typeof item !== "symbol";
      })
      .sort(compareCodePoints);
    const parts = keys.map((key) => `${JSON.stringify(key)}:${serialize(record[key])}`);
    return `{${parts.join(",")}}`;
  }
  // undefined/function/symbol at the root is not valid canonical JSON data.
  throw new TypeError(`Canonical JSON cannot serialize ${typeof value}`);
}

/**
 * Serialize any JSON-like value (including plain model objects) to the
 * canonical compact, key-sorted representation shared with the Python SDK.
 */
export function canonicalJson(value: unknown): string {
  return serialize(canonicalizeNumbers(value));
}

/** Alias matching the Python SDK name. */
export const canonical_json = canonicalJson;
