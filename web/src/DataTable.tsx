// 結果ビューの表: 並べ替え・絞り込み（文字の検索か、列を使った式）・TSV でコピー・強調する列・セルを押してパラメータに値を入れる
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { PValue } from './params';
import { appendCondition, cellCondition, looksLikeExpression, parseFilter } from './filterExpr';

const NUMBER_TYPES = /^(int2|int4|int8|smallint|integer|bigint|numeric|decimal|float4|float8|real|double precision|serial|bigserial|oid)\b/;
const STRING_TYPES = /^(text|varchar|character|bpchar|char|name|citext|"char")\b/;

/**
 * セルの値（文字）を、列の型に合わせてパラメータの値にする。型は JDBC の名前（int4、timestamptz など）でも、
 * format_type の名前（integer、timestamp without time zone など）でもよい。
 */
export function cellToParam(text: string | null, type: string): PValue {
  if (text === null) return { t: 'null' };
  const t = type.toLowerCase();
  if (NUMBER_TYPES.test(t)) return { t: 'number', v: text };
  if (t.startsWith('timestamp')) return { t: 'timestamp', v: text.replace(/(\.\d+)?([+-]\d{2}(:\d{2})?)?$/, '') };
  if (t === 'date') return { t: 'date', v: text };
  if (t === 'bool' || t === 'boolean') return { t: 'boolean', v: text === 't' || text === 'true' };
  if (STRING_TYPES.test(t)) return { t: 'string', v: text };
  // 列挙型・uuid・jsonb など: その型でバインドする（配列の _int4 は int4[]）
  return { t: 'pg', type: t.startsWith('_') ? `${t.slice(1)}[]` : type, v: text };
}

const FILTER_HELP = [
  '文字を入れると、どこかの列にその文字を含む行だけを出します。',
  '式も書けます（= や && などを含むと式として読みます）:',
  '  列 = 値 / 列 != 値 / 列 is-null / 列 is-empty',
  '  式 && 式 / 式 || 式 / ! 式 / ( 式 )',
  '空白や記号を含む列名・値は "..." で囲みます。',
].join('\n');

const isNumberType = (type: string | undefined) => !!type && NUMBER_TYPES.test(type.toLowerCase());

export function DataTable({
  columns,
  types,
  rows,
  lead,
  rowClass,
  highlight,
  onCell,
  actions,
  truncated,
  titles,
  onRow,
  rowEnabled,
  checked,
  onCheck,
}: {
  columns: string[];
  /** 列の型（なければ空文字） */
  types: string[];
  rows: (string | null)[][];
  /** 先頭に足す列（値の候補の「件数」など）。見出しと、行ごとの文字 */
  lead?: { header: string; cells: string[] };
  /** 行ごとの class（値の候補の「入力中」の行など） */
  rowClass?: (index: number) => string | undefined;
  /** 強調する列（値の候補で、パラメータと比べている列） */
  highlight?: string | null;
  /** セルを押したとき（パラメータに値を入れる）。なければ押せない */
  onCell?: (text: string | null, type: string) => void;
  /** 帯に足す操作（結果の「続きを取得」など） */
  actions?: ReactNode;
  /** 取った行のほかにも行がある（続きがある） */
  truncated?: boolean;
  /** 列の説明（DB のコメント。見出しにマウスを乗せると出す） */
  titles?: (string | undefined)[];
  /** 行の左端の「⤷」を押したとき（その行から関連データを集める）。なければ出さない */
  onRow?: (index: number, anchor: DOMRect) => void;
  /** 行の左端のボタンを押せるか（なければ、どの行も押せる） */
  rowEnabled?: (index: number) => boolean;
  /** 選んだ行（元の行の番号）。onCheck があれば、行の左端にチェックボックスを出す */
  checked?: Set<number>;
  onCheck?: (rows: Set<number>) => void;
}) {
  const allColumns = columns;
  const [filter, setFilter] = useState('');
  const [sort, setSort] = useState<{ col: number; desc: boolean } | null>(null);
  const [copied, setCopied] = useState(false);
  // 手で変えた列の幅（px。列の番号ごと）。列が変わったら（別の結果を見たら）戻す
  const [widths, setWidths] = useState<Record<number, number>>({});
  const columnsKey = columns.join('\u0000');
  useEffect(() => setWidths({}), [columnsKey]);
  // 隠した列（列の番号）。右クリックで切り替える。列が変わったら（別の結果を見たら）戻す
  const [hidden, setHidden] = useState<Set<number>>(new Set());
  useEffect(() => setHidden(new Set()), [columnsKey]);
  const [menu, setMenu] = useState<{ x: number; y: number; cell?: { col: number; value: string | null } } | null>(null);
  const shown = useMemo(() => columns.map((_, i) => i).filter((i) => !hidden.has(i)), [columns, hidden]);
  const openMenu = (e: React.MouseEvent, cell?: { col: number; value: string | null }) => {
    e.preventDefault();
    e.stopPropagation();
    setMenu({ x: e.clientX, y: e.clientY, cell });
  };
  /** 右クリックしたセルの値での条件を、絞り込みの欄の式に足す */
  const addFilter = (col: number, value: string | null, not: boolean) =>
    setFilter((old) => appendCondition(old, cellCondition(columns[col], value, not)));
  // 幅を変えるドラッグの直後の click で、並べ替えないため
  const resizing = useRef(false);

  const startResize = (e: React.MouseEvent, col: number) => {
    e.preventDefault();
    e.stopPropagation();
    const th = (e.currentTarget as HTMLElement).parentElement!;
    const x0 = e.clientX;
    const w0 = th.getBoundingClientRect().width;
    resizing.current = true;
    const move = (m: MouseEvent) => setWidths((old) => ({ ...old, [col]: Math.max(40, Math.round(w0 + m.clientX - x0)) }));
    const up = () => {
      document.removeEventListener('mousemove', move);
      document.removeEventListener('mouseup', up);
      document.body.classList.remove('col-resizing');
      window.setTimeout(() => (resizing.current = false));
    };
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseup', up);
    document.body.classList.add('col-resizing');
  };
  const widthStyle = (col: number) =>
    widths[col] === undefined ? undefined : { width: widths[col], minWidth: widths[col], maxWidth: widths[col] };

  // 絞り込みの欄が式（= や && などを含む）なら式として、そうでなければ文字の検索として使う。式として読めなければ、文字の検索にする（理由は欄の横に出す）
  const expr = useMemo(() => (looksLikeExpression(filter) ? parseFilter(filter, columns) : null), [filter, columns]);
  // 絞り込みと並べ替え（元の行の番号を持つ）
  const order = useMemo(() => {
    const q = filter.trim().toLowerCase();
    let idx = rows.map((_, i) => i);
    if (expr?.ok) idx = idx.filter((i) => expr.test(rows[i]));
    else if (q) idx = idx.filter((i) => rows[i].some((v) => v !== null && v.toLowerCase().includes(q)));
    if (sort) {
      const num = isNumberType(types[sort.col]);
      idx = [...idx].sort((a, b) => {
        const x = rows[a][sort.col];
        const y = rows[b][sort.col];
        // NULL は最後
        if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
        const c = num ? Number(x) - Number(y) : x.localeCompare(y, 'ja');
        return sort.desc ? -c : c;
      });
    }
    return idx;
  }, [rows, types, filter, sort, expr]);

  /** 見えている行・列を、TSV か CSV でコピーする */
  const copy = (format: 'tsv' | 'csv') => {
    const visible = order.map((i) => shown.map((c) => rows[i][c]));
    const columns = shown.map((c) => allColumns[c]);
    const esc = (v: string | null) => (v === null ? '' : v.replace(/[\t\n\r]/g, ' '));
    const text = format === 'csv' ? toCsv(columns, visible) : [columns.join('\t'), ...visible.map((r) => r.map(esc).join('\t'))].join('\n');
    navigator.clipboard.writeText(text).then(
      () => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1500);
      },
      () => undefined,
    );
  };
  const target = highlight ? columns.indexOf(highlight) : -1;

  return (
    <div className="data-table">
      <div className="data-table-bar">
        <input
          type="search"
          className={expr && !expr.ok ? 'invalid' : undefined}
          placeholder="絞り込む（文字、または name = taro && !(note is-null) のような式）"
          title={FILTER_HELP}
          aria-invalid={expr ? !expr.ok : undefined}
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
        {expr && !expr.ok && <span className="hint filter-error">式として読めないので、文字の検索にしています（{expr.error}）</span>}
        <span className="hint">
          {order.length === rows.length ? `${rows.length} 行` : `${order.length} / ${rows.length} 行`}
          {truncated && '（続きあり）'}
        </span>
        {actions}
        {copied && <span className="hint">コピーしました</span>}
        <TableMenu
          items={[
            { label: 'TSV でコピー', title: '見えている行を、タブ区切りでコピーします（Excel に貼れます）', onSelect: () => copy('tsv') },
            { label: 'CSV でコピー', title: '見えている行を、CSV でコピーします', onSelect: () => copy('csv') },
          ]}
        />
      </div>
      <div className="data-table-scroll" onContextMenu={openMenu}>
        <table>
          <thead>
            <tr>
              {onCheck && (
                <th className="row-check">
                  <input
                    type="checkbox"
                    aria-label="見えている行をすべて選ぶ"
                    checked={order.length > 0 && order.every((i) => checked?.has(i))}
                    onChange={(e) => {
                      const next = new Set(checked);
                      for (const i of order) {
                        if (e.target.checked) next.add(i);
                        else next.delete(i);
                      }
                      onCheck(next);
                    }}
                  />
                </th>
              )}
              {onRow && <th className="row-action" aria-label="関連データ" />}
              {lead && <th className="lead">{lead.header}</th>}
              {shown.map((i) => (
                <th
                  key={i}
                  className={i === target ? 'target' : undefined}
                  title={[titles?.[i], types[i]].filter(Boolean).join('\n') || undefined}
                  style={widthStyle(i)}
                  onClick={() => {
                    if (resizing.current) return;
                    setSort(sort?.col === i ? (sort.desc ? null : { col: i, desc: true }) : { col: i, desc: false });
                  }}
                >
                  {columns[i]}
                  {sort?.col === i && <span className="sort-mark">{sort.desc ? ' ▼' : ' ▲'}</span>}
                  <span
                    className="col-resize"
                    title="ドラッグで幅を変える（ダブルクリックで戻す）"
                    onMouseDown={(e) => startResize(e, i)}
                    onClick={(e) => e.stopPropagation()}
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                      setWidths((old) => {
                        const next = { ...old };
                        delete next[i];
                        return next;
                      });
                    }}
                  />
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {order.map((r) => (
              <tr key={r} className={rowClass?.(r)}>
                {onCheck && (
                  <td className="row-check">
                    <input
                      type="checkbox"
                      aria-label="この行を選ぶ"
                      checked={!!checked?.has(r)}
                      onChange={(e) => {
                        const next = new Set(checked);
                        if (e.target.checked) next.add(r);
                        else next.delete(r);
                        onCheck(next);
                      }}
                    />
                  </td>
                )}
                {onRow && (
                  <td className="row-action">
                    <button
                      type="button"
                      className="icon"
                      title={rowEnabled && !rowEnabled(r) ? 'この行には、出どころの表の値がありません' : 'この行から関連データを集める'}
                      disabled={!!rowEnabled && !rowEnabled(r)}
                      aria-label="関連データ"
                      onClick={(e) => onRow(r, e.currentTarget.getBoundingClientRect())}
                    >
                      ⤷
                    </button>
                  </td>
                )}
                {lead && <td className="lead">{lead.cells[r]}</td>}
                {shown.map((c) => (
                  <td
                    key={c}
                    className={
                      [c === target ? 'target' : '', rows[r][c] === null ? 'null' : '', onCell ? 'insertable' : '']
                        .filter(Boolean)
                        .join(' ') || undefined
                    }
                    title={rows[r][c] ?? 'NULL'}
                    style={widthStyle(c)}
                    onContextMenu={(e) => openMenu(e, { col: c, value: rows[r][c] })}
                    onClick={onCell ? () => onCell(rows[r][c], types[c] ?? '') : undefined}
                  >
                    {rows[r][c] ?? 'NULL'}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {menu && (
        <ColumnMenu
          at={menu}
          columns={columns}
          onFilter={(not) => menu.cell && addFilter(menu.cell.col, menu.cell.value, not)}
          hasFilters={filter !== ''}
          onClearFilters={() => setFilter('')}
          hidden={hidden}
          onToggle={(i) =>
            setHidden((old) => {
              const next = new Set(old);
              if (next.has(i)) next.delete(i);
              else next.add(i);
              return next;
            })
          }
          onShowAll={() => setHidden(new Set())}
          onClose={() => setMenu(null)}
        />
      )}
    </div>
  );
}

/** 右クリックで開く、列の表示・非表示のメニュー（外を押すか Esc で閉じる） */
function ColumnMenu({
  at,
  onFilter,
  hasFilters,
  onClearFilters,
  columns,
  hidden,
  onToggle,
  onShowAll,
  onClose,
}: {
  at: { x: number; y: number; cell?: { col: number; value: string | null } };
  /** 右クリックしたセルの値での条件を、絞り込みの欄の式に足す（true なら、その値を除く） */
  onFilter: (not: boolean) => void;
  hasFilters: boolean;
  onClearFilters: () => void;
  columns: string[];
  hidden: Set<number>;
  onToggle: (i: number) => void;
  onShowAll: () => void;
  onClose: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const down = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) onClose();
    };
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('mousedown', down);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('mousedown', down);
      document.removeEventListener('keydown', key);
    };
  }, [onClose]);
  return (
    <div ref={box} className="column-menu" role="menu" style={{ left: at.x, top: at.y }} onContextMenu={(e) => e.preventDefault()}>
      {at.cell && (
        <div className="column-menu-filter">
          {(() => {
            const shownValue =
              at.cell.value === null ? 'NULL' : at.cell.value.length > 30 ? `${at.cell.value.slice(0, 30)}…` : at.cell.value;
            const name = columns[at.cell.col];
            return (
              <>
                <button type="button" role="menuitem" onClick={() => (onFilter(false), onClose())}>
                  フィルター: {name} = {shownValue}
                </button>
                <button type="button" role="menuitem" onClick={() => (onFilter(true), onClose())}>
                  除外: {name} ≠ {shownValue}
                </button>
              </>
            );
          })()}
        </div>
      )}
      {hasFilters && (
        <div className="column-menu-filter">
          <button type="button" role="menuitem" onClick={() => (onClearFilters(), onClose())}>
            絞り込みを消す
          </button>
        </div>
      )}
      <div className="column-menu-head">
        <span>
          列の表示（{columns.length - hidden.size} / {columns.length}）
        </span>
        <button type="button" className="link" disabled={hidden.size === 0} onClick={onShowAll}>
          すべて表示
        </button>
      </div>
      <ul>
        {columns.map((c, i) => (
          <li key={i}>
            <label>
              <input type="checkbox" checked={!hidden.has(i)} onChange={() => onToggle(i)} /> {c}
            </label>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** 表の操作のメニュー（⋯ を押すと開く。項目を選ぶか、外を押すと閉じる） */
/** 表の「⋯」のメニューの項目 */
type MenuItem = { label: string; title?: string; onSelect: () => void };

/** CSV（NULL は空。カンマ・引用符・改行を含む値は引用符で囲む） */
function toCsv(columns: string[], rows: (string | null)[][]): string {
  const cell = (v: string | null) => (v === null ? '' : /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  return [columns, ...rows].map((r) => r.map(cell).join(',')).join('\r\n');
}

function TableMenu({ items }: { items: MenuItem[] }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);
  return (
    <span className="table-menu" ref={box}>
      <button type="button" className="icon" aria-label="表の操作" aria-expanded={open} title="表の操作" onClick={() => setOpen(!open)}>
        ⋯
      </button>
      {open && (
        <span className="table-menu-list" role="menu">
          {items.map((it) => (
            <button
              key={it.label}
              type="button"
              role="menuitem"
              title={it.title}
              onClick={() => {
                setOpen(false);
                it.onSelect();
              }}
            >
              {it.label}
            </button>
          ))}
        </span>
      )}
    </span>
  );
}
