export type YamlValue = string | number | boolean | null | YamlValue[] | { [key: string]: YamlValue }
export interface YamlMapping { [key: string]: YamlValue }

export class YamlError extends Error {
  constructor(message: string, readonly line?: number) {
    super(line === undefined
      ? message
      : `line ${line}: ${message}`)
    this.name = 'YamlError'
  }
}

/** Scalar coercion: only the shapes a frontmatter realistically uses. */
export function parseScalar(raw: string, line: number): YamlValue {
  const value = raw.trim()
  if (!value) {
    return null
  }
  if (value === 'true') {
    return true
  }
  if (value === 'false') {
    return false
  }
  if (value === 'null' || value === '~') {
    return null
  }
  // Quoted strings keep everything literally, including leading zeros.
  if ((value.startsWith('"') && value.endsWith('"') && value.length >= 2)
    || (value.startsWith('\'') && value.endsWith('\'') && value.length >= 2)) {
    const inner = value.slice(1, -1)
    return value.startsWith('"')
      ? unescapeDouble(inner, line)
      : inner.replace(/''/g, '\'')
  }
  // Inline list: [a, b, "c, d"]
  if (value.startsWith('[')) {
    if (!value.endsWith(']')) {
      throw new YamlError(`Unterminated inline list: ${value}`, line)
    }
    return splitInlineList(value.slice(1, -1), line)
  }
  // Inline mapping is deliberately unsupported; it hides nesting in one line.
  if (value.startsWith('{')) {
    throw new YamlError('Inline mappings are not supported in frontmatter; use a block mapping', line)
  }
  if (/^-?\d+$/.test(value)) {
    return Number(value)
  }
  if (/^-?\d+\.\d+$/.test(value)) {
    return Number(value)
  }
  return value
}

function unescapeDouble(value: string, line: number): string {
  let result = ''
  for (let i = 0; i < value.length; i++) {
    const char = value[i]!
    if (char === '\\' && i + 1 < value.length) {
      const next = value[++i]!
      result += next === 'n'
        ? '\n'
        : next === 't'
          ? '\t'
          : next === '"'
            ? '"'
            : next === '\\'
              ? '\\'
              : next
      continue
    }
    if (char === '"') {
      throw new YamlError('Unescaped double quote inside a double-quoted string', line)
    }
    result += char
  }
  return result
}

/** Split `a, b, "c, d"` respecting quotes. */
function splitInlineList(body: string, line: number): YamlValue[] {
  const items: YamlValue[] = []
  let current = ''
  let quote: string | null = null
  for (const char of body) {
    if (quote) {
      current += char
      if (char === quote) {
        quote = null
      }
      continue
    }
    if (char === '"' || char === '\'') {
      quote = char
      current += char
      continue
    }
    if (char === ',') {
      items.push(parseScalar(current, line))
      current = ''
      continue
    }
    current += char
  }
  if (current.trim() || body.trim() === '') {
    items.push(parseScalar(current, line))
  }
  return items
}
