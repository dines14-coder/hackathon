/**
 * Deterministic stage-condition mini-language (spec Task 4 "conditions" /
 * Phase 2 stabilization A1.3).
 *
 * Conditions gate whether a pipeline stage is executed at runtime. They are
 * parsed with a tiny recursive-descent parser and evaluated against a fixed
 * context — there is NO code execution, no `eval`, and no dynamic field
 * access beyond the allowlisted context keys.
 *
 * Grammar:
 *   condition := or
 *   or        := and ( "||" and )*
 *   and       := unary ( "&&" unary )*
 *   unary     := "!" unary | "(" or ")" | comparison
 *   comparison:= lhs ( "==" | "!=" ) rhs
 *   lhs       := "ref" | "branch" | "trigger" | "commitSha" | "inputs." IDENT
 *   rhs       := QUOTED_STRING | BARE_TOKEN
 *
 * Example:  ref == "main" && trigger != "SCM_WEBHOOK"
 */

export interface ConditionContext {
  /** The git ref the execution runs against (branch or tag). */
  ref?: string;
  /** Alias of ref — the branch name when known. */
  branch?: string;
  /** Execution trigger (MANUAL, SCM_WEBHOOK, ...). */
  trigger?: string;
  /** Full or short commit sha when known. */
  commitSha?: string;
  /** Pipeline inputs supplied at trigger time (all strings). */
  inputs?: Record<string, string>;
}

export type ConditionNode =
  | { kind: "not"; operand: ConditionNode }
  | { kind: "and"; left: ConditionNode; right: ConditionNode }
  | { kind: "or"; left: ConditionNode; right: ConditionNode }
  | { kind: "comparison"; op: "==" | "!="; lhs: string; rhs: string };

export class ConditionSyntaxError extends Error {
  readonly position: number;
  constructor(message: string, position: number) {
    super(`Invalid stage condition at position ${position}: ${message}`);
    this.name = "ConditionSyntaxError";
    this.position = position;
  }
}

export class ConditionEvalError extends Error {
  constructor(message: string) {
    super(`Stage condition error: ${message}`);
    this.name = "ConditionEvalError";
  }
}

const IDENT = /^[a-zA-Z0-9_-]+/;
const ALLOWED_LHS = new Set(["ref", "branch", "trigger", "commitsha"]);

/** Parses a condition expression; throws ConditionSyntaxError when invalid. */
export function parseCondition(expr: string): ConditionNode {
  const tokens = tokenize(expr);
  let pos = 0;

  const peek = (): Token | undefined => tokens[pos];
  const next = (): Token | undefined => tokens[pos++];

  function expect(kind: Token["kind"]): Token {
    const tok = next();
    if (!tok || tok.kind !== kind) {
      throw new ConditionSyntaxError(
        `expected ${kind} but found ${tok ? `"${tok.value}"` : "end of expression"}`,
        tok?.start ?? expr.length,
      );
    }
    return tok;
  }

  function parseOr(): ConditionNode {
    let node = parseAnd();
    while (peek()?.kind === "or") {
      next();
      node = { kind: "or", left: node, right: parseAnd() };
    }
    return node;
  }

  function parseAnd(): ConditionNode {
    let node = parseUnary();
    while (peek()?.kind === "and") {
      next();
      node = { kind: "and", left: node, right: parseUnary() };
    }
    return node;
  }

  function parseUnary(): ConditionNode {
    const tok = peek();
    if (!tok) throw new ConditionSyntaxError("expected a comparison", expr.length);
    if (tok.kind === "not") {
      next();
      return { kind: "not", operand: parseUnary() };
    }
    if (tok.kind === "lparen") {
      next();
      const inner = parseOr();
      expect("rparen");
      return inner;
    }
    return parseComparison();
  }

  function parseComparison(): ConditionNode {
    const lhsTok = expect("ident");
    let lhs = lhsTok.value;
    while (peek()?.kind === "dot") {
      next();
      lhs += `.${expect("ident").value}`;
    }
    validateLhs(lhs, lhsTok.start);
    const opTok = peek();
    if (opTok?.kind !== "eq" && opTok?.kind !== "neq") {
      throw new ConditionSyntaxError(
        `expected "==" or "!=" after "${lhs}" but found ${opTok ? `"${opTok.value}"` : "end of expression"}`,
        opTok?.start ?? expr.length,
      );
    }
    next();
    const rhsTok = peek();
    if (!rhsTok || (rhsTok.kind !== "string" && rhsTok.kind !== "ident")) {
      throw new ConditionSyntaxError(
        `expected a value after "${opTok.value}"`,
        rhsTok?.start ?? expr.length,
      );
    }
    next();
    return { kind: "comparison", op: opTok.kind === "eq" ? "==" : "!=", lhs, rhs: rhsTok.value };
  }

  function validateLhs(lhs: string, start: number): void {
    if (lhs.startsWith("inputs.")) {
      const key = lhs.slice("inputs.".length);
      if (key.length === 0) {
        throw new ConditionSyntaxError(`"inputs." must be followed by a key`, start);
      }
      return;
    }
    if (!ALLOWED_LHS.has(lhs.toLowerCase())) {
      throw new ConditionSyntaxError(
        `unknown context key "${lhs}" (allowed: ref, branch, trigger, commitSha, inputs.<key>)`,
        start,
      );
    }
  }

  const ast = parseOr();
  if (peek() !== undefined) {
    throw new ConditionSyntaxError(`unexpected "${peek()!.value}" after the expression`, peek()!.start);
  }
  return ast;
}

/** Evaluates a parsed condition against the execution context. */
export function evaluateCondition(node: ConditionNode, ctx: ConditionContext): boolean {
  switch (node.kind) {
    case "not":
      return !evaluateCondition(node.operand, ctx);
    case "and":
      return evaluateCondition(node.left, ctx) && evaluateCondition(node.right, ctx);
    case "or":
      return evaluateCondition(node.left, ctx) || evaluateCondition(node.right, ctx);
    case "comparison":
      return compare(node.lhs, node.op, node.rhs, ctx);
  }
}

function compare(lhs: string, op: "==" | "!=", rhs: string, ctx: ConditionContext): boolean {
  const value = resolveLhs(lhs, ctx);
  // Missing context values never match anything (== false, != true) — a
  // condition can only pass on evidence that actually exists.
  if (value === undefined) {
    return op === "!=";
  }
  const eq = value === rhs;
  return op === "==" ? eq : !eq;
}

function resolveLhs(lhs: string, ctx: ConditionContext): string | undefined {
  if (lhs.startsWith("inputs.")) {
    const key = lhs.slice("inputs.".length);
    return ctx.inputs?.[key];
  }
  switch (lhs.toLowerCase()) {
    case "ref":
      return ctx.ref;
    case "branch":
      return ctx.branch ?? ctx.ref;
    case "trigger":
      return ctx.trigger;
    case "commitsha":
      return ctx.commitSha;
    default:
      throw new ConditionEvalError(`unknown context key "${lhs}"`);
  }
}

// ---------------------------------------------------------------------------
// Tokenizer
// ---------------------------------------------------------------------------

type Token =
  | { kind: "ident" | "string"; value: string; start: number }
  | { kind: "eq" | "neq" | "and" | "or" | "not" | "lparen" | "rparen" | "dot"; value: string; start: number };

function tokenize(expr: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < expr.length) {
    const ch = expr[i];
    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
      i += 1;
      continue;
    }
    if (ch === "=") {
      if (expr[i + 1] === "=") {
        tokens.push({ kind: "eq", value: "==", start: i });
        i += 2;
        continue;
      }
      throw new ConditionSyntaxError(`"${ch}" is not valid (use "==")`, i);
    }
    if (ch === "!") {
      if (expr[i + 1] === "=") {
        tokens.push({ kind: "neq", value: "!=", start: i });
        i += 2;
      } else {
        tokens.push({ kind: "not", value: "!", start: i });
        i += 1;
      }
      continue;
    }
    if (ch === "&") {
      if (expr[i + 1] === "&") {
        tokens.push({ kind: "and", value: "&&", start: i });
        i += 2;
        continue;
      }
      throw new ConditionSyntaxError(`"&" is not valid (use "&&")`, i);
    }
    if (ch === "|") {
      if (expr[i + 1] === "|") {
        tokens.push({ kind: "or", value: "||", start: i });
        i += 2;
        continue;
      }
      throw new ConditionSyntaxError(`"|" is not valid (use "||")`, i);
    }
    if (ch === "(") {
      tokens.push({ kind: "lparen", value: "(", start: i });
      i += 1;
      continue;
    }
    if (ch === ")") {
      tokens.push({ kind: "rparen", value: ")", start: i });
      i += 1;
      continue;
    }
    if (ch === ".") {
      tokens.push({ kind: "dot", value: ".", start: i });
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      let end = i + 1;
      while (end < expr.length && expr[end] !== quote) end += 1;
      if (end >= expr.length) {
        throw new ConditionSyntaxError("unterminated quoted string", i);
      }
      tokens.push({ kind: "string", value: expr.slice(i + 1, end), start: i });
      i = end + 1;
      continue;
    }
    const match = IDENT.exec(expr.slice(i));
    if (match) {
      tokens.push({ kind: "ident", value: match[0], start: i });
      i += match[0].length;
      continue;
    }
    throw new ConditionSyntaxError(`unexpected character "${ch}"`, i);
  }
  return tokens;
}

/**
 * One-shot helper: parse + evaluate a condition string. Returns a result
 * instead of throwing so callers can surface the problem on the stage.
 */
export function evaluateConditionString(
  expr: string,
  ctx: ConditionContext,
): { passed: boolean } | { error: string } {
  try {
    const ast = parseCondition(expr);
    return { passed: evaluateCondition(ast, ctx) };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}
