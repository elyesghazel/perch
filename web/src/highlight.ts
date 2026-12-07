// Syntax colours for fenced code in chat (#152). A small tokenizer for the
// languages agents write most, not a grammar: it finds comments, strings,
// numbers, keywords, types, calls and keys, which is what the eye scans for.
// Unknown languages and very long blocks stay plain text. Every token is a
// slice of the input, so joining them gives the code back unchanged.

/** c comment, s string, n number or literal, k keyword, t type or tag,
 *  f function, p property, key or attribute, v variable or meta,
 *  a added line, d removed line. */
export type Kind = "c" | "s" | "n" | "k" | "t" | "f" | "p" | "v" | "a" | "d";
export interface Token {
  k: Kind | null;
  v: string;
}

type Rule = [Kind | null, RegExp];

const words = (list: string) => new Set(list.split(" "));

const C_COMMENT: Rule[] = [["c", /\/\/[^\n]*/y], ["c", /\/\*[\s\S]*?(?:\*\/|$)/y]];
const HASH_COMMENT: Rule = ["c", /#[^\n]*/y];
const DQ: Rule = ["s", /"(?:[^"\\\n]|\\.)*"?/y];
const SQ: Rule = ["s", /'(?:[^'\\\n]|\\.)*'?/y];
const NUM: Rule = ["n", /(?:0[xob][\da-f_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:e[+-]?\d+)?)[a-z\d]*/iy];

interface Lang {
  rules: Rule[];
  keywords: Set<string>;
  literals?: Set<string>;
  /** Capitalised words are types. */
  types?: boolean;
  /** Keywords match whatever their case (SQL). */
  fold?: boolean;
}

const JS_KW = words(
  "as async await break case catch class const continue debugger default delete do else enum export extends finally for from function get if implements import in instanceof interface let new of private protected public readonly return satisfies set static super switch this throw try type typeof var void while with yield keyof declare namespace abstract",
);
const js: Lang = {
  rules: [...C_COMMENT, DQ, SQ, ["s", /`(?:[^`\\]|\\[\s\S])*`?/y], NUM],
  keywords: JS_KW,
  literals: words("true false null undefined NaN Infinity"),
  types: true,
};
const rust: Lang = {
  rules: [...C_COMMENT, ["s", /b?r#*"[\s\S]*?"#*/y], ["s", /b?"(?:[^"\\]|\\[\s\S])*"?/y], ["s", /b?'(?:[^'\\\n]|\\.)'/y], ["v", /'[a-z_]\w*/y], ["v", /#!?\[[^\]\n]*\]/y], ["f", /[a-z_]\w*!(?!=)/y], NUM],
  keywords: words(
    "as async await break const continue crate dyn else enum extern fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait type unsafe use where while",
  ),
  literals: words("true false None Some Ok Err"),
  types: true,
};
const go: Lang = {
  rules: [...C_COMMENT, DQ, ["s", /`[^`]*`?/y], ["s", /'(?:[^'\\\n]|\\.)*'/y], NUM],
  keywords: words(
    "break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var",
  ),
  literals: words("true false nil iota"),
  types: true,
};
const python: Lang = {
  rules: [HASH_COMMENT, ["s", /[rbfu]{0,2}(?:"""[\s\S]*?(?:"""|$)|'''[\s\S]*?(?:'''|$))/iy], ["s", /[rbfu]{0,2}(?:"(?:[^"\\\n]|\\.)*"?|'(?:[^'\\\n]|\\.)*'?)/iy], ["v", /@[\w.]+/y], NUM],
  keywords: words(
    "and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield match case self",
  ),
  literals: words("True False None"),
  types: true,
};
const bash: Lang = {
  rules: [["c", /(?<![^\s;|&(])#[^\n]*/y], DQ, SQ, ["v", /\$(?:\{[^}\n]*\}?|\(|[\w@#?$!*-])/y], ["p", /(?<![\w-])--?[a-z][\w-]*/iy], NUM],
  keywords: words(
    "if then else elif fi for while until do done case esac in function return local export readonly unset declare source exit break continue select time",
  ),
  literals: words("true false"),
};
const json: Lang = {
  rules: [...C_COMMENT, ["p", /"(?:[^"\\\n]|\\.)*"(?=\s*:)/y], DQ, ["n", /-?\d+(?:\.\d+)?(?:e[+-]?\d+)?/iy]],
  keywords: new Set(),
  literals: words("true false null"),
};
const toml: Lang = {
  rules: [HASH_COMMENT, ["t", /^[ \t]*\[\[?[^\]\n]*\]\]?/my], ["s", /"""[\s\S]*?(?:"""|$)|'''[\s\S]*?(?:'''|$)/y], DQ, SQ, ["p", /[\w.-]+(?=[ \t]*=)/y], ["n", /\d{4}-\d\d-\d\d(?:[T ][\d:.]+(?:Z|[+-]\d\d:\d\d)?)?/y], NUM],
  keywords: new Set(),
  literals: words("true false inf nan"),
};
const yaml: Lang = {
  rules: [["c", /(?<![^\s])#[^\n]*/y], ["p", /[\w.-][\w .-]*(?=:(?:\s|$))/y], ["p", /"[^"\n]*"(?=:\s)/y], DQ, SQ, ["v", /[&*][\w-]+/y], ["k", /^---$/my], NUM],
  keywords: new Set(),
  literals: words("true false null yes no on off True False Null ~"),
};
const html: Lang = {
  rules: [["c", /<!--[\s\S]*?(?:-->|$)/y], ["k", /<!doctype[^>]*>/iy], ["t", /<\/?[a-z][\w:.-]*|\/?>/iy], ["p", /[\w:@.-]+(?==)/y], DQ, SQ, ["v", /&[#\w]+;/y]],
  keywords: new Set(),
};
const css: Lang = {
  rules: [["c", /\/\*[\s\S]*?(?:\*\/|$)/y], DQ, SQ, ["k", /@[\w-]+/y], ["p", /-{0,2}[a-z][\w-]*(?=\s*:(?![^;{}]*\{))/iy], ["n", /#[\da-f]{3,8}\b/iy], ["n", /-?\d*\.?\d+(?:%|[a-z]+)?/iy], ["f", /[a-z-]+(?=\()/iy]],
  keywords: words("!important"),
};
const sql: Lang = {
  rules: [["c", /--[^\n]*/y], ["c", /\/\*[\s\S]*?(?:\*\/|$)/y], ["s", /'(?:[^']|'')*'?/y], ["p", /"[^"\n]*"/y], NUM],
  keywords: words(
    "select from where and or not insert into values update set delete create table index view drop alter add column primary key foreign references join left right inner outer full cross on as group by order having limit offset distinct union all case when then else end is in like between exists returning with default unique constraint asc desc begin commit rollback transaction if",
  ),
  literals: words("null true false"),
  fold: true,
};

const LANGS: Record<string, Lang | "diff"> = {
  js, javascript: js, jsx: js, mjs: js, cjs: js, ts: js, typescript: js, tsx: js, mts: js,
  rust, rs: rust,
  go, golang: go,
  python, py: python,
  bash, sh: bash, shell: bash, zsh: bash, fish: bash, console: bash, shellsession: bash,
  json, jsonc: json, json5: json,
  toml,
  yaml, yml: yaml,
  html, xml: html, svg: html, vue: html,
  css, scss: css, less: css,
  sql, postgres: sql, postgresql: sql, sqlite: sql, mysql: sql,
  diff: "diff", patch: "diff",
};

/** Beyond this a block stays plain, so a huge paste doesn't stall the chat. */
export const MAX_HIGHLIGHT = 20_000;

/** Whether `lang` (a fence's info string) gets colours. */
export function knownLang(lang: string): boolean {
  return lang.trim().split(/\s/)[0].toLowerCase() in LANGS;
}

function push(out: Token[], k: Kind | null, v: string) {
  const last = out.at(-1);
  if (last && last.k === k) last.v += v;
  else out.push({ k, v });
}

function diff(code: string): Token[] {
  const out: Token[] = [];
  for (const line of code.split(/(?<=\n)/)) {
    const k: Kind | null = /^(?:\+\+\+|---|diff |index )/.test(line) ? "c"
      : line.startsWith("@@") ? "v"
      : line.startsWith("+") ? "a"
      : line.startsWith("-") ? "d"
      : null;
    // The line break stays outside, so a tinted row ends at its own text.
    const body = line.endsWith("\n") ? line.slice(0, -1) : line;
    if (body) push(out, k, body);
    if (body !== line) push(out, null, "\n");
  }
  return out;
}

const IDENT = /[A-Za-z_$][\w$]*/y;
const CALL = /\s*\(/y;
const PLAIN = /\s+|[^\sA-Za-z_$\d"'`#/<@&*$\[!-]+|./y;

/** The code as tokens; plain text (one token) for an unknown language. */
export function highlight(lang: string, code: string): Token[] {
  const spec = LANGS[lang.trim().split(/\s/)[0].toLowerCase()];
  if (!spec || code.length > MAX_HIGHLIGHT) return [{ k: null, v: code }];
  if (spec === "diff") return diff(code);
  const out: Token[] = [];
  let at = 0;
  next: while (at < code.length) {
    for (const [k, re] of spec.rules) {
      re.lastIndex = at;
      const m = re.exec(code);
      if (m && m[0]) {
        push(out, k, m[0]);
        at += m[0].length;
        continue next;
      }
    }
    IDENT.lastIndex = at;
    const id = IDENT.exec(code);
    if (id) {
      const word = id[0];
      const key = spec.fold ? word.toLowerCase() : word;
      CALL.lastIndex = at + word.length;
      const member = code[at - 1] === ".";
      const k: Kind | null = !member && spec.keywords.has(key) ? "k"
        : !member && spec.literals?.has(word) ? "n"
        : spec.types && /^[A-Z]/.test(word) && /[a-z]/.test(word) ? "t"
        : CALL.test(code) ? "f"
        : null;
      push(out, k, word);
      at += word.length;
      continue;
    }
    PLAIN.lastIndex = at;
    const plain = PLAIN.exec(code)![0];
    push(out, null, plain);
    at += plain.length;
  }
  return out;
}
