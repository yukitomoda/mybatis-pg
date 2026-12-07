import { describe, expect, it } from 'vitest';
import { appendCondition, cellCondition, looksLikeExpression, parseFilter } from './filterExpr';

const cols = ['id', 'name', 'note', 'full name'];
const rows: (string | null)[][] = [
  ['1', 'taro', 'memo', 'A B'],
  ['2', 'hanako', null, 'C'],
  ['3', 'taro', '', 'A B'],
];
const run = (src: string) => {
  const r = parseFilter(src, cols);
  if (!r.ok) throw new Error(r.error);
  return rows.filter(r.test).map((x) => x[0]);
};

describe('parseFilter', () => {
  it('= と !=', () => {
    expect(run('name = taro')).toEqual(['1', '3']);
    expect(run('name=taro')).toEqual(['1', '3']);
    expect(run('name != taro')).toEqual(['2']);
    expect(run('note != memo')).toEqual(['2', '3']);
  });
  it('is-null と is-empty', () => {
    expect(run('note is-null')).toEqual(['2']);
    expect(run('note is-empty')).toEqual(['3']);
  });
  it('&& || ! と括弧、&& は || より先', () => {
    expect(run('name = taro && note = memo')).toEqual(['1']);
    expect(run('id = 1 || id = 2 && name = hanako')).toEqual(['1', '2']);
    expect(run('(id = 1 || id = 2) && name = taro')).toEqual(['1']);
    expect(run('!(name = taro)')).toEqual(['2']);
    expect(run('! note is-null && name = taro')).toEqual(['1', '3']);
    expect(run('!!(id = 1)')).toEqual(['1']);
  });
  it('引用符と、大文字小文字を問わない列名', () => {
    expect(run('"full name" = "A B"')).toEqual(['1', '3']);
    expect(run('NAME = hanako')).toEqual(['2']);
    expect(run('name = "ta\\"ro"')).toEqual([]);
  });
  it('読めない式は理由を返す', () => {
    for (const bad of ['', 'name', 'name =', 'zzz = 1', '(id = 1', 'id = 1 &&', 'id = 1 id = 2', 'id & 1', 'name = "x', 'id like 1']) {
      const r = parseFilter(bad, cols);
      expect(r.ok, bad).toBe(false);
    }
  });
});

describe('helpers', () => {
  it('cellCondition は parseFilter で同じ行に戻る', () => {
    const cases: [string, string | null, boolean][] = [
      ['name', 'taro', false],
      ['full name', 'A B', true],
      ['note', null, false],
      ['note', null, true],
      ['note', '', false],
    ];
    for (const [c, v, not] of cases) {
      const r = parseFilter(cellCondition(c, v, not), cols);
      expect(r.ok, cellCondition(c, v, not)).toBe(true);
    }
    const r = parseFilter(cellCondition('note', '', false), cols);
    expect(r.ok && rows.filter(r.test).length).toBe(1);
  });
  it('appendCondition は || を括弧で囲む', () => {
    expect(appendCondition('', 'a = 1')).toBe('a = 1');
    expect(appendCondition('a = 1', 'b = 2')).toBe('a = 1 && b = 2');
    expect(appendCondition('a = 1 || a = 2', 'b = 2')).toBe('(a = 1 || a = 2) && b = 2');
  });
  it('looksLikeExpression', () => {
    expect(looksLikeExpression('taro')).toBe(false);
    expect(looksLikeExpression('name = taro')).toBe(true);
    expect(looksLikeExpression('note is-null')).toBe(true);
  });
});
