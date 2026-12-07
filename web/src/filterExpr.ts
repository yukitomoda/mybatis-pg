// 結果ビューの「絞り込む」欄の式。
//   column = value / column != value / column is-null / column is-empty
//   expression && expression / expression || expression / ! expression / ( expression )
// 列名と値は、空白や記号を含むときは "..." で囲む（中の " と \ は \" と \\ で書く）。
// 値は文字として比べる（NULL との比べ方: = は偽、!= は真。is-empty は '' だけ。NULL は is-null）。

export type FilterResult = { ok: true; test: (row: (string | null)[]) => boolean } | { ok: false; error: string };

type Token = { kind: 'op' | 'word' | 'string'; text: string; at: number };

const SPECIAL = /[\s()=!&|"]/;

function tokenize(src: string): Token[] | string {
  const out: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (/\s/.test(ch)) {
      i++;
    } else if (ch === '(' || ch === ')') {
      out.push({ kind: 'op', text: ch, at: i++ });
    } else if (src.startsWith('&&', i) || src.startsWith('||', i) || src.startsWith('!=', i)) {
      out.push({ kind: 'op', text: src.slice(i, i + 2), at: i });
      i += 2;
    } else if (ch === '=' || ch === '!') {
      out.push({ kind: 'op', text: ch, at: i++ });
    } else if (ch === '"') {
      let s = '';
      const at = i++;
      for (;;) {
        if (i >= src.length) return `${at + 1} 文字目の " が閉じていません`;
        const c = src[i++];
        if (c === '"') break;
        if (c === '\\' && i < src.length) s += src[i++];
        else s += c;
      }
      out.push({ kind: 'string', text: s, at });
    } else if (ch === '&' || ch === '|') {
      return `${i + 1} 文字目の ${ch} は、${ch}${ch} と書いてください`;
    } else {
      let j = i;
      while (j < src.length && !SPECIAL.test(src[j])) j++;
      out.push({ kind: 'word', text: src.slice(i, j), at: i });
      i = j;
    }
  }
  return out;
}

type Row = (string | null)[];
type Test = (row: Row) => boolean;

/** 式を読む。読めなければ、その理由を返す */
export function parseFilter(src: string, columns: string[]): FilterResult {
  const tokens = tokenize(src);
  if (typeof tokens === 'string') return { ok: false, error: tokens };
  let pos = 0;
  class Fail extends Error {}
  const fail = (msg: string): never => {
    throw new Fail(msg);
  };
  const peek = () => tokens[pos];
  const isOp = (t: Token | undefined, text: string) => !!t && t.kind === 'op' && t.text === text;
  const column = (t: Token | undefined): number => {
    if (!t || t.kind === 'op') return fail(t ? `${t.at + 1} 文字目: 列の名前が要ります` : '式が途中で終わっています（列の名前が要ります）');
    let i = columns.indexOf(t.text);
    if (i < 0) i = columns.findIndex((c) => c.toLowerCase() === t.text.toLowerCase());
    if (i < 0) fail(`列「${t.text}」がありません`);
    return i;
  };

  const parseOr = (): Test => {
    let left = parseAnd();
    while (isOp(peek(), '||')) {
      pos++;
      const l = left;
      const r = parseAnd();
      left = (row) => l(row) || r(row);
    }
    return left;
  };
  const parseAnd = (): Test => {
    let left = parseNot();
    while (isOp(peek(), '&&')) {
      pos++;
      const l = left;
      const r = parseNot();
      left = (row) => l(row) && r(row);
    }
    return left;
  };
  const parseNot = (): Test => {
    if (isOp(peek(), '!')) {
      pos++;
      const inner = parseNot();
      return (row) => !inner(row);
    }
    return parsePrimary();
  };
  const parsePrimary = (): Test => {
    const t = peek();
    if (isOp(t, '(')) {
      pos++;
      const inner = parseOr();
      if (!isOp(peek(), ')')) fail('「)」が足りません');
      pos++;
      return inner;
    }
    const col = column(t);
    pos++;
    const op = peek();
    if (!op) return fail(`「${columns[col]}」のあとに、= や != などが要ります`);
    pos++;
    if (op.kind === 'word' && op.text === 'is-null') return (row) => row[col] === null;
    if (op.kind === 'word' && op.text === 'is-empty') return (row) => row[col] === '';
    if (isOp(op, '=') || isOp(op, '!=')) {
      const v = peek();
      if (!v || v.kind === 'op') return fail(`${op.text} のあとに、値が要ります`);
      pos++;
      const eq = isOp(op, '=');
      return eq ? (row) => row[col] === v.text : (row) => row[col] !== v.text;
    }
    return fail(`${op.at + 1} 文字目: = ・ != ・ is-null ・ is-empty のどれかが要ります`);
  };

  try {
    if (tokens.length === 0) return { ok: false, error: '式が空です' };
    const test = parseOr();
    if (pos < tokens.length) fail(`${tokens[pos].at + 1} 文字目: ここから先を読めません（&& か || でつないでください）`);
    return { ok: true, test };
  } catch (e) {
    if (e instanceof Fail) return { ok: false, error: e.message };
    throw e;
  }
}

/** 式に書く文字（空白や記号を含む、または空なら " で囲む） */
export function quoteWord(s: string): string {
  if (s !== '' && !SPECIAL.test(s) && s !== 'is-null' && s !== 'is-empty') return s;
  return `"${s.replace(/[\\"]/g, '\\$&')}"`;
}

/** 右クリックのメニューから、絞り込みの欄に足す式（その列の値と等しい／等しくない／NULL／空） */
export function cellCondition(column: string, value: string | null, not: boolean): string {
  const c = quoteWord(column);
  if (value === null) return not ? `!(${c} is-null)` : `${c} is-null`;
  return `${c} ${not ? '!=' : '='} ${quoteWord(value)}`;
}

/** 今の式に、もう 1 つの条件を && でつなぐ（欄が空ならそのまま） */
export function appendCondition(current: string, cond: string): string {
  const t = current.trim();
  if (!t) return cond;
  // || を含む式は、つなぐ前に括弧で囲む
  const base = /\|\|/.test(t) ? `(${t})` : t;
  return `${base} && ${cond}`;
}

/** 式のように見えるか（式として読めなくても、文字の検索にはせず、理由を出す） */
export function looksLikeExpression(s: string): boolean {
  return /[=!&|()]|\bis-(null|empty)\b/.test(s);
}
