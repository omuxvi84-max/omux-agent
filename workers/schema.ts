import { stableStringify } from './protocol';

type Context = { root: unknown; nodes: number };
const has = (value: object, key: string): boolean => Object.prototype.hasOwnProperty.call(value, key);
const object = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value));

function pointer(root: unknown, reference: string): unknown {
  if (!reference.startsWith('#/')) throw new Error('Only local schema references are supported');
  let current = root;
  for (const raw of reference.slice(2).split('/')) {
    const key = raw.replace(/~1/g, '/').replace(/~0/g, '~');
    if (!object(current) || !has(current, key)) throw new Error('Schema reference was not found');
    current = current[key];
  }
  return current;
}

function typeMatches(type: string, value: unknown): boolean {
  if (type === 'object') return object(value);
  if (type === 'array') return Array.isArray(value);
  if (type === 'string') return typeof value === 'string';
  if (type === 'integer') return typeof value === 'number' && Number.isInteger(value);
  if (type === 'number') return typeof value === 'number' && Number.isFinite(value);
  if (type === 'boolean') return typeof value === 'boolean';
  if (type === 'null') return value === null;
  return false;
}

function typeError(type: string, path: string): string {
  if (type === 'string') return `${path} must be text`;
  if (type === 'integer') return `${path} must be a whole number`;
  if (type === 'number') return `${path} must be a number`;
  if (type === 'boolean') return `${path} must be true or false`;
  if (type === 'array') return `${path} must be an array`;
  if (type === 'object') return `${path} must be an object`;
  return `${path} has an invalid type`;
}

/**
 * Validate untrusted MCP input against a bounded JSON Schema subset. Remote
 * references, executable formats and unbounded recursion are rejected.
 */
export function validateJsonSchema(schema: unknown, value: unknown, path = 'arguments', context?: Context, depth = 0): string | null {
  const ctx = context ?? { root: schema, nodes: 0 };
  if (++ctx.nodes > 1_000 || depth > 12) return 'Schema is too complex';
  if (schema === true) return null;
  if (schema === false) return `${path} is not permitted`;
  if (!object(schema)) return 'Invalid JSON schema';
  const node = schema;
  try {
    if (typeof node.$ref === 'string') {
      let resolved: unknown;
      try { resolved = pointer(ctx.root, node.$ref); }
      catch (error) { return error instanceof Error ? error.message : 'Invalid schema reference'; }
      return validateJsonSchema(resolved, value, path, ctx, depth + 1);
    }
    if (node.$ref !== undefined) return 'Invalid schema reference';
    if (node.nullable === true && value === null) return null;
    for (const key of ['anyOf', 'oneOf', 'allOf'] as const) {
      const alternatives = node[key];
      if (alternatives === undefined) continue;
      if (!Array.isArray(alternatives) || !alternatives.length || alternatives.length > 20) return 'Invalid schema alternatives';
      const results = alternatives.map((alternative) => validateJsonSchema(alternative, value, path, ctx, depth + 1));
      if (key === 'allOf' && results.some(Boolean)) return results.find(Boolean) ?? `${path} is invalid`;
      if (key === 'anyOf' && results.every(Boolean)) return `${path} does not match an allowed schema`;
      if (key === 'oneOf' && results.filter((result) => !result).length !== 1) return `${path} does not match exactly one schema`;
    }
    if (node.not !== undefined && !validateJsonSchema(node.not, value, path, ctx, depth + 1)) return `${path} is not permitted`;
    if (has(node, 'const') && stableStringify(node.const) !== stableStringify(value)) return `Invalid ${path}`;
    if (Array.isArray(node.enum)) {
      if (node.enum.length > 100 || !node.enum.some((entry) => stableStringify(entry) === stableStringify(value))) return `Invalid ${path}`;
    }
    const declared = node.type === undefined ? [] : Array.isArray(node.type) ? node.type : [node.type];
    if (declared.some((type) => typeof type !== 'string')) return 'Invalid schema type';
    if (declared.length && !declared.some((type) => typeMatches(type as string, value))) return typeError(declared[0] as string, path);

    if (object(value)) {
      if (node.required !== undefined) {
        if (!Array.isArray(node.required) || node.required.some((key) => typeof key !== 'string')) return 'Invalid required schema';
        for (const key of node.required) if (!has(value, key) || value[key] == null || value[key] === '') return `Missing ${key}`;
      }
      const properties = object(node.properties) ? node.properties : {};
      for (const [key, child] of Object.entries(properties)) {
        if (has(value, key)) {
          const error = validateJsonSchema(child, value[key], `${path}.${key}`, ctx, depth + 1);
          if (error) return error;
        }
      }
      const known = new Set(Object.keys(properties));
      for (const key of Object.keys(value)) {
        if (known.has(key)) continue;
        if (node.additionalProperties === false) return `${path}.${key} is not permitted`;
        if (object(node.additionalProperties) || typeof node.additionalProperties === 'boolean') {
          const error = validateJsonSchema(node.additionalProperties, value[key], `${path}.${key}`, ctx, depth + 1);
          if (error) return error;
        }
      }
    }
    if (Array.isArray(value)) {
      if (typeof node.minItems === 'number' && value.length < node.minItems) return `${path} has too few items`;
      if (typeof node.maxItems === 'number' && value.length > node.maxItems) return `${path} has too many items`;
      if (node.uniqueItems === true && new Set(value.map((entry) => stableStringify(entry))).size !== value.length) return `${path} items must be unique`;
      if (node.items !== undefined) {
        if (Array.isArray(node.items)) {
          for (let i = 0; i < Math.min(value.length, node.items.length); i++) {
            const error = validateJsonSchema(node.items[i], value[i], `${path}[${i}]`, ctx, depth + 1);
            if (error) return error;
          }
        } else {
          for (let i = 0; i < value.length; i++) {
            const error = validateJsonSchema(node.items, value[i], `${path}[${i}]`, ctx, depth + 1);
            if (error) return error;
          }
        }
      }
    }
    if (typeof value === 'string') {
      if (typeof node.minLength === 'number' && value.length < node.minLength) return `${path} is too short`;
      if (typeof node.maxLength === 'number' && value.length > node.maxLength) return `${path} is too long`;
      if (typeof node.pattern === 'string') {
        // Avoid evaluating arbitrary/reDoS-prone expressions from a server.
        if (node.pattern.length > 100 || /\([^)]*[*+][^)]*[*+]/.test(node.pattern)) return 'Pattern schema is not supported';
        try { if (!new RegExp(node.pattern, 'u').test(value.slice(0, 10_000))) return `${path} has an invalid format`; }
        catch { return 'Invalid pattern schema'; }
      }
    }
    if (typeof value === 'number') {
      if (typeof node.minimum === 'number' && value < node.minimum) return `${path} is too small`;
      if (typeof node.maximum === 'number' && value > node.maximum) return `${path} is too large`;
      if (typeof node.exclusiveMinimum === 'number' && value <= node.exclusiveMinimum) return `${path} is too small`;
      if (typeof node.exclusiveMaximum === 'number' && value >= node.exclusiveMaximum) return `${path} is too large`;
    }
    return null;
  } catch { return 'Invalid or unsupported JSON schema'; }
}
