/**
 * Safe expression evaluator + {{path}} template interpolation.
 * No eval(), no Function() — a small recursive-descent parser over a
 * restricted grammar suitable for deterministic business rules.
 *
 * Supported:
 *   literals:  123, 1.5, 'text', "text", true, false, null
 *   paths:     steps.s1.output.status, inputs.orderId, env.USER, vars.x
 *   operators: + - * / % == != < <= > >= && || ! and `in` (array membership)
 *   grouping:  ( ... )
 *   calls:     exists(x), len(x), lower(x), upper(x), trim(x),
 *              contains(a,b), startsWith(a,b), endsWith(a,b),
 *              default(x, fallback), abs(x), round(x), now()
 *
 * Template syntax: {{ path.or.expression }}
 */

export type ExprValue = string | number | boolean | null | ExprValue[] | { [k: string]: ExprValue };

export class ExpressionError extends Error {
  constructor(
    message: string,
    public readonly position?: number,
  ) {
    super(message);
    this.name = 'ExpressionError';
  }
}

// ---------------------------------------------------------------------------
// Tokenizer
// ---------------------------------------------------------------------------

type TokenType = 'num' | 'str' | 'ident' | 'op' | 'lparen' | 'rparen' | 'comma' | 'eof';

interface Token {
  type: TokenType;
  value: string;
  pos: number;
}

const OPERATORS = [
  '&&', '||', '==', '!=', '<=', '>=', '<', '>',
  '+', '-', '*', '/', '%', '!',
] as const;

function tokenize(input: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < input.length) {
    const ch = input[i]!;
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === '(') {
      tokens.push({ type: 'lparen', value: '(', pos: i++ });
      continue;
    }
    if (ch === ')') {
      tokens.push({ type: 'rparen', value: ')', pos: i++ });
      continue;
    }
    if (ch === ',') {
      tokens.push({ type: 'comma', value: ',', pos: i++ });
      continue;
    }
    if (ch === "'" || ch === '"') {
      const quote = ch;
      let j = i + 1;
      let out = '';
      while (j < input.length && input[j] !== quote) {
        if (input[j] === '\\' && j + 1 < input.length) {
          out += input[j + 1];
          j += 2;
          continue;
        }
        out += input[j];
        j++;
      }
      if (j >= input.length) throw new ExpressionError(`Unterminated string at ${i}`, i);
      tokens.push({ type: 'str', value: out, pos: i });
      i = j + 1;
      continue;
    }
    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(input[i + 1] ?? ''))) {
      let j = i;
      while (j < input.length && /[0-9.]/.test(input[j]!)) j++;
      tokens.push({ type: 'num', value: input.slice(i, j), pos: i });
      i = j;
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      let j = i;
      while (j < input.length && /[A-Za-z0-9_.]/.test(input[j]!)) j++;
      tokens.push({ type: 'ident', value: input.slice(i, j), pos: i });
      i = j;
      continue;
    }
    const op = OPERATORS.find((o) => input.startsWith(o, i));
    if (op) {
      tokens.push({ type: 'op', value: op, pos: i });
      i += op.length;
      continue;
    }
    throw new ExpressionError(`Unexpected character '${ch}' at ${i}`, i);
  }
  tokens.push({ type: 'eof', value: '', pos: input.length });
  return tokens;
}

// ---------------------------------------------------------------------------
// AST
// ---------------------------------------------------------------------------

type Node =
  | { k: 'lit'; v: ExprValue }
  | { k: 'path'; parts: string[] }
  | { k: 'unary'; op: string; a: Node }
  | { k: 'binary'; op: string; a: Node; b: Node }
  | { k: 'call'; name: string; args: Node[] };

// ---------------------------------------------------------------------------
// Parser (precedence climbing)
// ---------------------------------------------------------------------------

const BINARY_PRECEDENCE: Record<string, number> = {
  '||': 1,
  '&&': 2,
  '==': 3,
  '!=': 3,
  '<': 4,
  '<=': 4,
  '>': 4,
  '>=': 4,
  '+': 5,
  '-': 5,
  '*': 6,
  '/': 6,
  '%': 6,
};

const KNOWN_FUNCTIONS = new Set([
  'exists', 'len', 'lower', 'upper', 'trim', 'contains',
  'startsWith', 'endsWith', 'default', 'abs', 'round', 'now',
]);

function parse(tokens: Token[]): Node {
  let pos = 0;
  const peek = () => tokens[pos]!;
  const next = () => tokens[pos++]!;

  function parseExpression(minPrec: number): Node {
    let left = parseUnary();
    for (;;) {
      const t = peek();
      if (t.type !== 'op') break;
      const prec = BINARY_PRECEDENCE[t.value];
      if (prec === undefined || prec < minPrec) break;
      next();
      const right = parseExpression(prec + 1);
      left = { k: 'binary', op: t.value, a: left, b: right };
    }
    return left;
  }

  function parseUnary(): Node {
    const t = peek();
    if (t.type === 'op' && (t.value === '!' || t.value === '-')) {
      next();
      return { k: 'unary', op: t.value, a: parseUnary() };
    }
    return parsePrimary();
  }

  function parsePrimary(): Node {
    const t = next();
    if (t.type === 'num') return { k: 'lit', v: Number(t.value) };
    if (t.type === 'str') return { k: 'lit', v: t.value };
    if (t.type === 'ident') {
      if (t.value === 'true') return { k: 'lit', v: true };
      if (t.value === 'false') return { k: 'lit', v: false };
      if (t.value === 'null') return { k: 'lit', v: null };
      // function call?
      if (peek().type === 'lparen') {
        if (!KNOWN_FUNCTIONS.has(t.value)) {
          throw new ExpressionError(`Unknown function "${t.value}"`, t.pos);
        }
        next(); // (
        const args: Node[] = [];
        if (peek().type !== 'rparen') {
          args.push(parseExpression(0));
          while (peek().type === 'comma') {
            next();
            args.push(parseExpression(0));
          }
        }
        if (next().type !== 'rparen') throw new ExpressionError('Expected )', t.pos);
        return { k: 'call', name: t.value, args };
      }
      return { k: 'path', parts: t.value.split('.') };
    }
    if (t.type === 'lparen') {
      const inner = parseExpression(0);
      if (next().type !== 'rparen') throw new ExpressionError('Expected )', t.pos);
      return inner;
    }
    throw new ExpressionError(`Unexpected token "${t.value}"`, t.pos);
  }

  const ast = parseExpression(0);
  if (peek().type !== 'eof') {
    throw new ExpressionError(`Unexpected trailing input at ${peek().pos}`, peek().pos);
  }
  return ast;
}

// ---------------------------------------------------------------------------
// Evaluator
// ---------------------------------------------------------------------------

const cache = new Map<string, Node>();

function getAst(expr: string): Node {
  let ast = cache.get(expr);
  if (!ast) {
    ast = parse(tokenize(expr));
    if (cache.size > 1000) cache.clear();
    cache.set(expr, ast);
  }
  return ast;
}

function resolvePath(root: Record<string, unknown>, parts: string[]): ExprValue {
  let cur: unknown = root;
  for (const p of parts) {
    if (cur === null || cur === undefined) return null;
    if (typeof cur !== 'object') return null;
    cur = (cur as Record<string, unknown>)[p];
  }
  return cur === undefined ? null : (cur as ExprValue);
}

function truthy(v: ExprValue): boolean {
  if (v === null || v === false) return false;
  if (v === 0 || v === '') return false;
  if (Array.isArray(v)) return v.length > 0;
  return true;
}

function evalNode(node: Node, root: Record<string, unknown>): ExprValue {
  switch (node.k) {
    case 'lit':
      return node.v;
    case 'path':
      return resolvePath(root, node.parts);
    case 'unary': {
      const a = evalNode(node.a, root);
      if (node.op === '!') return !truthy(a);
      if (node.op === '-') return -Number(a);
      throw new ExpressionError(`Unknown unary ${node.op}`);
    }
    case 'binary': {
      const op = node.op;
      if (op === '&&') return truthy(evalNode(node.a, root)) && truthy(evalNode(node.b, root));
      if (op === '||') return truthy(evalNode(node.a, root)) || truthy(evalNode(node.b, root));
      const a = evalNode(node.a, root);
      const b = evalNode(node.b, root);
      switch (op) {
        case '==':
          return looseEquals(a, b);
        case '!=':
          return !looseEquals(a, b);
        case '<':
          return cmp(a, b) < 0;
        case '<=':
          return cmp(a, b) <= 0;
        case '>':
          return cmp(a, b) > 0;
        case '>=':
          return cmp(a, b) >= 0;
        case '+':
          if (typeof a === 'string' || typeof b === 'string') return String(a) + String(b);
          return Number(a) + Number(b);
        case '-':
          return Number(a) - Number(b);
        case '*':
          return Number(a) * Number(b);
        case '/':
          return Number(a) / Number(b);
        case '%':
          return Number(a) % Number(b);
        default:
          throw new ExpressionError(`Unknown operator ${op}`);
      }
    }
    case 'call': {
      const args = node.args.map((a) => evalNode(a, root));
      return callFunction(node.name, args);
    }
  }
}

function looseEquals(a: ExprValue, b: ExprValue): boolean {
  if (typeof a === 'number' || typeof b === 'number') {
    if ((typeof a === 'number' || typeof a === 'string') && (typeof b === 'number' || typeof b === 'string')) {
      if (a !== null && b !== null && String(a).trim() !== '' && String(b).trim() !== '') {
        return Number(a) === Number(b);
      }
    }
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((v, i) => looseEquals(v, b[i]!));
  }
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    return JSON.stringify(a) === JSON.stringify(b);
  }
  return a === b;
}

function cmp(a: ExprValue, b: ExprValue): number {
  const na = Number(a);
  const nb = Number(b);
  if (!Number.isNaN(na) && !Number.isNaN(nb) && String(a).trim() !== '' && String(b).trim() !== '') {
    return na - nb;
  }
  const sa = String(a ?? '');
  const sb = String(b ?? '');
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

function callFunction(name: string, args: ExprValue[]): ExprValue {
  switch (name) {
    case 'exists':
      return args[0] !== null && args[0] !== undefined;
    case 'len': {
      const a = args[0];
      if (typeof a === 'string') return a.length;
      if (Array.isArray(a)) return a.length;
      if (a && typeof a === 'object') return Object.keys(a).length;
      return 0;
    }
    case 'lower':
      return String(args[0] ?? '').toLowerCase();
    case 'upper':
      return String(args[0] ?? '').toUpperCase();
    case 'trim':
      return String(args[0] ?? '').trim();
    case 'contains': {
      const hay = args[0];
      const needle = args[1];
      if (Array.isArray(hay)) return hay.some((h) => looseEquals(h, needle ?? null));
      return String(hay ?? '').includes(String(needle ?? ''));
    }
    case 'startsWith':
      return String(args[0] ?? '').startsWith(String(args[1] ?? ''));
    case 'endsWith':
      return String(args[0] ?? '').endsWith(String(args[1] ?? ''));
    case 'default':
      return args[0] === null || args[0] === undefined || args[0] === '' ? (args[1] ?? null) : args[0]!;
    case 'abs':
      return Math.abs(Number(args[0]));
    case 'round': {
      const places = args.length > 1 ? Number(args[1]) : 0;
      const f = 10 ** places;
      return Math.round(Number(args[0]) * f) / f;
    }
    case 'now':
      return new Date().toISOString();
    default:
      throw new ExpressionError(`Unknown function ${name}`);
  }
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/** Evaluate an expression against a context root. Returns a typed value. */
export function evaluateExpression(expression: string, root: Record<string, unknown>): ExprValue {
  return evalNode(getAst(expression), root);
}

/** Evaluate an expression and coerce to boolean (for `when` guards / rules). */
export function evaluateCondition(expression: string, root: Record<string, unknown>): boolean {
  return truthy(evaluateExpression(expression, root));
}

const TEMPLATE_RE = /\{\{\s*([^}]+?)\s*\}\}/g;

/**
 * Resolve templates in a string.
 * - "{{ path }}" alone → returns the raw value (preserves types for objects/arrays/numbers)
 * - embedded "{{ path }}" in larger text → string interpolation
 */
export function interpolate(template: string, root: Record<string, unknown>): unknown {
  const whole = template.match(/^\{\{\s*([^}]+?)\s*\}\}$/);
  if (whole) return evaluateExpression(whole[1]!, root);
  return template.replace(TEMPLATE_RE, (_m, expr: string) => {
    const v = evaluateExpression(expr.trim(), root);
    if (v === null || v === undefined) return '';
    if (typeof v === 'object') return JSON.stringify(v);
    return String(v);
  });
}

/** Deep-walk an input structure and interpolate every string leaf. */
export function interpolateDeep<T>(value: T, root: Record<string, unknown>): T {
  if (typeof value === 'string') return interpolate(value, root) as T;
  if (Array.isArray(value)) return value.map((v) => interpolateDeep(v, root)) as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = interpolateDeep(v, root);
    return out as T;
  }
  return value;
}
