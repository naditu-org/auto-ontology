/**
 * Shared string, identifier, and tokenization utilities for auto-ontology.
 * Zero external dependencies.
 */

export function cleanIdent(raw) {
  if (!raw) return '';
  let s = String(raw).trim();
  // Strip trailing ASC/DESC or collation modifiers inside key lists
  s = s.replace(/\s+(ASC|DESC)\b.*$/i, '').trim();
  // Remove surrounding quotes on each dotted segment, keep final object name
  const segments = [];
  let cur = '';
  let quote = null;
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (quote) {
      if ((quote === '[' && ch === ']') || ch === quote) {
        quote = null;
      } else {
        cur += ch;
      }
    } else if (ch === '"' || ch === '`' || ch === '[') {
      quote = ch;
    } else if (ch === '.') {
      if (cur.trim()) segments.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) segments.push(cur.trim());
  const last = segments.length > 0 ? segments[segments.length - 1] : s;
  return last.replace(/^["`\[\]]+|["`\[\]]+$/g, '').trim();
}

export function extractSchemaAndTable(raw) {
  const s = String(raw || '').trim();
  const parts = [];
  let cur = '';
  let quote = null;
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (quote) {
      if ((quote === '[' && ch === ']') || ch === quote) quote = null;
      else cur += ch;
    } else if (ch === '"' || ch === '`' || ch === '[') {
      quote = ch;
    } else if (ch === '.') {
      if (cur.trim()) parts.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) parts.push(cur.trim());
  if (parts.length >= 2) {
    return {
      schema: parts[parts.length - 2].replace(/^["`\[\]]+|["`\[\]]+$/g, ''),
      table: parts[parts.length - 1].replace(/^["`\[\]]+|["`\[\]]+$/g, ''),
    };
  }
  return { schema: null, table: cleanIdent(s) };
}

export function toWords(name) {
  const cleaned = cleanIdent(name)
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2');
  return cleaned.split(/[_\-\s]+/).filter(Boolean);
}

export function toPascalCase(name) {
  return toWords(name)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
    .join('');
}

export function toCamelCase(name) {
  const pascal = toPascalCase(name);
  return pascal ? pascal.charAt(0).toLowerCase() + pascal.slice(1) : '';
}

export function toSnakeCase(name) {
  return toWords(name)
    .map((part) => part.toLowerCase())
    .join('_');
}

export function singularize(word) {
  const w = String(word || '').toLowerCase();
  if (w.length <= 3) return w;
  if (w.endsWith('ies') && w.length > 4) return `${w.slice(0, -3)}y`;
  if (/(sses|shes|ches|xes|zes)$/.test(w)) return w.slice(0, -2);
  if (w.endsWith('s') && !w.endsWith('ss') && !w.endsWith('us') && !w.endsWith('is')) {
    return w.slice(0, -1);
  }
  return w;
}

/**
 * Strip -- and /* ... *\/ SQL comments while preserving string literals.
 */
export function stripSqlComments(sql) {
  const s = String(sql || '');
  let out = '';
  let i = 0;
  let inSingle = false;
  let inDouble = false;

  while (i < s.length) {
    const ch = s[i];
    const next = s[i + 1];

    if (inSingle) {
      out += ch;
      if (ch === "'" && next === "'") {
        out += next;
        i += 2;
        continue;
      }
      if (ch === '\\' && next) {
        out += next;
        i += 2;
        continue;
      }
      if (ch === "'") inSingle = false;
      i += 1;
      continue;
    }

    if (inDouble) {
      out += ch;
      if (ch === '"') inDouble = false;
      i += 1;
      continue;
    }

    if (ch === "'") {
      inSingle = true;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      out += ch;
      i += 1;
      continue;
    }

    // Line comment --
    if (ch === '-' && next === '-') {
      while (i < s.length && s[i] !== '\n') i += 1;
      continue;
    }

    // MySQL # line comment
    if (ch === '#') {
      while (i < s.length && s[i] !== '\n') i += 1;
      continue;
    }

    // Block comment /* ... */
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < s.length && !(s[i] === '*' && s[i + 1] === '/')) i += 1;
      i += 2;
      out += ' ';
      continue;
    }

    out += ch;
    i += 1;
  }

  return out;
}

/**
 * Split a string by top-level commas, respecting nested parentheses and quotes.
 */
export function splitTopLevelCommas(body) {
  const parts = [];
  let depth = 0;
  let current = '';
  let quote = null;

  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i];
    const next = body[i + 1];

    if (quote) {
      current += ch;
      if (quote === "'" && ch === "'" && next === "'") {
        current += next;
        i += 1;
        continue;
      }
      if (ch === '\\' && next) {
        current += next;
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }

    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
      current += ch;
      continue;
    }

    if (ch === '(') depth += 1;
    else if (ch === ')') depth = Math.max(0, depth - 1);

    if (ch === ',' && depth === 0) {
      if (current.trim()) parts.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

/**
 * Extract the balanced parenthesized substring starting at openParenIndex.
 */
export function readBalancedParens(src, openParenIndex) {
  let depth = 0;
  let quote = null;

  for (let i = openParenIndex; i < src.length; i += 1) {
    const ch = src[i];
    const next = src[i + 1];

    if (quote) {
      if (quote === "'" && ch === "'" && next === "'") {
        i += 1;
        continue;
      }
      if (ch === '\\' && next) {
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }

    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
      continue;
    }

    if (ch === '(') depth += 1;
    else if (ch === ')') {
      depth -= 1;
      if (depth === 0) {
        return {
          body: src.slice(openParenIndex + 1, i),
          endIndex: i,
        };
      }
    }
  }
  return null;
}

/**
 * Normalize raw SQL / Prisma / OpenAPI types to portable JSON Schema & TypeScript types.
 */
export function normalizeType(rawType) {
  const t = String(rawType || 'string').trim().toLowerCase();
  const base = t.replace(/\([^)]*\)/g, '').replace(/\[\]$/, '').trim();

  if (/^(int|int2|int4|int8|integer|bigint|smallint|tinyint|mediumint|serial|bigserial|smallserial)$/.test(base)) {
    return { semanticType: 'integer', jsonType: 'integer', tsType: 'number' };
  }
  if (/^(numeric|decimal|dec|money|smallmoney|float|float4|float8|double|double precision|real|number)$/.test(base)) {
    return { semanticType: 'decimal', jsonType: 'number', tsType: 'number' };
  }
  if (/^(bool|boolean|bit)$/.test(base)) {
    return { semanticType: 'boolean', jsonType: 'boolean', tsType: 'boolean' };
  }
  if (/^(json|jsonb|object)$/.test(base)) {
    return { semanticType: 'json', jsonType: 'object', tsType: 'Record<string, unknown>' };
  }
  if (/^(uuid|uniqueidentifier)$/.test(base)) {
    return { semanticType: 'uuid', jsonType: 'string', tsType: 'string', format: 'uuid' };
  }
  if (/^(date)$/.test(base)) {
    return { semanticType: 'date', jsonType: 'string', tsType: 'string', format: 'date' };
  }
  if (/^(timestamp|timestamptz|timestamp with time zone|timestamp without time zone|datetime|datetime2|smalldatetime)$/.test(base)) {
    return { semanticType: 'timestamp', jsonType: 'string', tsType: 'string', format: 'date-time' };
  }
  return { semanticType: 'string', jsonType: 'string', tsType: 'string' };
}

export function unescapeSqlString(raw) {
  return String(raw || '').replace(/''/g, "'").replace(/\\'/g, "'");
}
