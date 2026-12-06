/**
 * Deterministic JSON serialization used for signing and hashing the manifest.
 *
 * Rules: object keys sorted lexicographically (UTF-16 code unit order), no whitespace,
 * `undefined` object members dropped, arrays preserved in order, numbers serialized via
 * JSON.stringify (finite only — NaN/Infinity rejected), strings escaped by JSON.stringify.
 * Same input → byte-identical output on every runtime.
 */
export function canonicalJsonStringify(value: unknown): string {
  return serialize(value, 0);
}

function serialize(value: unknown, depth: number): string {
  if (depth > 64) {
    throw new Error('canonicalJson: nesting too deep');
  }
  if (value === null) return 'null';
  switch (typeof value) {
    case 'string':
      return JSON.stringify(value);
    case 'number':
      if (!Number.isFinite(value)) {
        throw new Error('canonicalJson: non-finite number');
      }
      return JSON.stringify(value);
    case 'boolean':
      return value ? 'true' : 'false';
    case 'undefined':
      throw new Error('canonicalJson: undefined is not serializable at top level or in arrays');
    case 'bigint':
    case 'function':
    case 'symbol':
      throw new Error(`canonicalJson: unsupported type ${typeof value}`);
    default:
      break;
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => serialize(v === undefined ? null : v, depth + 1)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  const parts: string[] = [];
  for (const key of keys) {
    parts.push(`${JSON.stringify(key)}:${serialize(obj[key], depth + 1)}`);
  }
  return `{${parts.join(',')}}`;
}
