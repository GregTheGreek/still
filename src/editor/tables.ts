import type { Node } from "prosemirror-model";
import { TextSelection, type Command, type EditorState, type Transaction } from "prosemirror-state";
import { schema } from "./schema";

/**
 * Editing GFM tables (ARCHITECTURE.md §4). A table is rows of cells, the
 * first row its header. Tab and Enter move between cells and add a row at
 * the end; Enter on an empty last row leaves the table. The Format menu's
 * table commands add and delete rows and columns.
 */

const { table, table_row, table_cell, paragraph } = schema.nodes;

interface CellAt {
  table: Node;
  /** Where the table starts. */
  pos: number;
  row: number;
  col: number;
}

/** The table cell the selection's head is in. */
export function cellAround(state: EditorState): CellAt | null {
  const { $head } = state.selection;
  for (let d = $head.depth; d > 2; d--) {
    if ($head.node(d).type !== table_cell) continue;
    return { table: $head.node(d - 2), pos: $head.before(d - 2), row: $head.index(d - 2), col: $head.index(d - 1) };
  }
  return null;
}

/** The position at the end of a cell's text. */
function cellEnd(t: Node, pos: number, row: number, col: number): number {
  let at = pos + 1;
  for (let r = 0; r < row; r++) at += t.child(r).nodeSize;
  at += 1;
  const cells = t.child(row);
  for (let c = 0; c < col; c++) at += cells.child(c).nodeSize;
  return at + 1 + cells.child(col).content.size;
}

/** An empty row, each cell aligned as the header cell above it. */
function emptyRow(header: Node, isHeader = false): Node {
  const cells: Node[] = [];
  header.forEach((cell) => cells.push(table_cell.create({ header: isHeader, align: cell.attrs.align })));
  return table_row.create(null, cells);
}

/** A new table: a header and one row, three columns. */
function newTable(headers: string[] = ["", "", ""]): Node {
  const header = table_row.create(
    null,
    headers.map((text) => table_cell.create({ header: true }, text ? schema.text(text) : null)),
  );
  return table.create(null, [header, emptyRow(header)]);
}

/** Puts `t` at `from`–`to`, with the caret at the end of cell (row, col). */
function placeTable(tr: Transaction, from: number, to: number, t: Node, row: number, col: number): Transaction {
  tr.replaceWith(from, to, t);
  return tr.setSelection(TextSelection.create(tr.doc, cellEnd(t, from, row, col))).scrollIntoView();
}

/** Inserts a table: in place of an empty paragraph, or after the caret's block. */
export const insertTable: Command = (state, dispatch) => {
  if (cellAround(state)) return false;
  const { $from } = state.selection;
  if (!$from.parent.isTextblock || $from.depth < 1) return false;
  const index = $from.index($from.depth - 1);
  if (!$from.node($from.depth - 1).canReplaceWith(index, index + 1, table)) return false;
  if (dispatch) {
    const empty = $from.parent.type === paragraph && $from.parent.content.size === 0;
    const at = empty ? $from.before() : $from.after();
    dispatch(placeTable(state.tr, at, empty ? $from.after() : at, newTable(), 0, 0));
  }
  return true;
};

/** A paragraph that is only `| a | b |`, turned into a table with those
 *  headers and the caret in its first empty row, as Enter does. */
export function tableFromLine(state: EditorState, dispatch?: (tr: Transaction) => void): boolean {
  const { $from, empty } = state.selection;
  const para = $from.parent;
  if (!empty || para.type !== paragraph || $from.parentOffset !== para.content.size) return false;
  const m = /^\|(.*[^\\])\|\s*$/.exec(para.textContent);
  if (!m) return false;
  const index = $from.index($from.depth - 1);
  if (!$from.node($from.depth - 1).canReplaceWith(index, index + 1, table)) return false;
  if (dispatch) {
    const headers = m[1].split(/(?<!\\)\|/).map((cell) => cell.trim().replace(/\\\|/g, "|"));
    dispatch(placeTable(state.tr, $from.before(), $from.after(), newTable(headers), 1, 0));
  }
  return true;
}

/** Rebuilds the caret's table from its cells after `edit` changes them,
 *  in one step, then puts the caret in the cell `edit` returns. An edit
 *  that leaves no cells deletes the table. */
function editTable(edit: (rows: Node[][], at: CellAt) => { row: number; col: number }): Command {
  return (state, dispatch) => {
    const at = cellAround(state);
    if (!at) return false;
    if (!dispatch) return true;
    const rows: Node[][] = [];
    at.table.forEach((row) => {
      const cells: Node[] = [];
      row.forEach((cell) => cells.push(cell));
      rows.push(cells);
    });
    const target = edit(rows, at);
    const kept = rows.filter((cells) => cells.length);
    const end = at.pos + at.table.nodeSize;
    if (!kept.length) {
      dispatch(deleteTableAt(state.tr, at.pos, end));
      return true;
    }
    const t = table.create(
      null,
      kept.map((cells, r) =>
        table_row.create(
          null,
          cells.map((cell) => (cell.attrs.header === (r === 0) ? cell : table_cell.create({ ...cell.attrs, header: r === 0 }, cell.content))),
        ),
      ),
    );
    const row = Math.min(target.row, t.childCount - 1);
    const col = Math.min(target.col, t.child(row).childCount - 1);
    dispatch(placeTable(state.tr, at.pos, end, t, row, col));
    return true;
  };
}

/** Removes a table, leaving the caret where it was. */
function deleteTableAt(tr: Transaction, from: number, to: number): Transaction {
  tr.replaceWith(from, to, paragraph.create());
  return tr.setSelection(TextSelection.near(tr.doc.resolve(from + 1))).scrollIntoView();
}

export const addRow = editTable((rows, { table: t, row, col }) => {
  rows.splice(row + 1, 0, emptyCells(t.child(0)));
  return { row: row + 1, col };
});

export const addColumn = editTable((rows, { row, col }) => {
  rows.forEach((cells, r) => cells.splice(col + 1, 0, table_cell.create({ header: r === 0 })));
  return { row, col: col + 1 };
});

export const deleteRow = editTable((rows, { row, col }) => {
  rows[row] = [];
  return { row: Math.max(0, row - 1), col };
});

export const deleteColumn = editTable((rows, { row, col }) => {
  for (const cells of rows) cells.splice(col, 1);
  return { row, col: Math.max(0, col - 1) };
});

export const deleteTable: Command = (state, dispatch) => {
  const at = cellAround(state);
  if (!at) return false;
  dispatch?.(deleteTableAt(state.tr, at.pos, at.pos + at.table.nodeSize));
  return true;
};

function emptyCells(header: Node): Node[] {
  const cells: Node[] = [];
  emptyRow(header).forEach((cell) => cells.push(cell));
  return cells;
}

/** Tab: the next cell, adding a row after the last one. Shift-Tab: the
 *  previous cell. */
export function nextCell(backwards: boolean): Command {
  return (state, dispatch) => {
    const at = cellAround(state);
    if (!at) return false;
    const { table: t, pos, row, col } = at;
    const width = t.child(row).childCount;
    if (backwards) {
      if (row === 0 && col === 0) return true;
      const r = col > 0 ? row : row - 1;
      const c = col > 0 ? col - 1 : t.child(r).childCount - 1;
      dispatch?.(state.tr.setSelection(TextSelection.create(state.doc, cellEnd(t, pos, r, c))).scrollIntoView());
      return true;
    }
    if (col + 1 < width) {
      dispatch?.(state.tr.setSelection(TextSelection.create(state.doc, cellEnd(t, pos, row, col + 1))).scrollIntoView());
      return true;
    }
    if (row + 1 < t.childCount) {
      dispatch?.(state.tr.setSelection(TextSelection.create(state.doc, cellEnd(t, pos, row + 1, 0))).scrollIntoView());
      return true;
    }
    return addRowAndGo(state, dispatch, at);
  };
}

function addRowAndGo(state: EditorState, dispatch: ((tr: Transaction) => void) | undefined, at: CellAt): boolean {
  if (dispatch) {
    const end = at.pos + at.table.nodeSize - 1;
    const tr = state.tr.insert(end, emptyRow(at.table.child(0)));
    dispatch(tr.setSelection(TextSelection.create(tr.doc, end + 2)).scrollIntoView());
  }
  return true;
}

/** Enter: the cell below. On the last row it adds a row, or, when that row
 *  is empty, removes it and leaves the table for the paragraph after it. */
export const enterInTable: Command = (state, dispatch) => {
  const at = cellAround(state);
  if (!at) return false;
  const { table: t, pos, row, col } = at;
  if (row + 1 < t.childCount) {
    dispatch?.(state.tr.setSelection(TextSelection.create(state.doc, cellEnd(t, pos, row + 1, col))).scrollIntoView());
    return true;
  }
  const last = t.child(row);
  if (row === 0 || last.content.size !== last.childCount * 2) return addRowAndGo(state, dispatch, at);
  if (dispatch) {
    const rowFrom = pos + t.nodeSize - 1 - last.nodeSize;
    const tr = state.tr.delete(rowFrom, rowFrom + last.nodeSize);
    dispatch(leave(tr, pos + t.nodeSize - last.nodeSize, 1));
  }
  return true;
};

/** Puts the caret in the paragraph just after (dir 1) or before (dir -1)
 *  the block at `edge`, making an empty one unless one is there. */
function leave(tr: Transaction, edge: number, dir: 1 | -1): Transaction {
  const $edge = tr.doc.resolve(edge);
  const next = dir > 0 ? $edge.nodeAfter : $edge.nodeBefore;
  if (next?.type === paragraph && next.content.size === 0) {
    return tr.setSelection(TextSelection.create(tr.doc, dir > 0 ? edge + 1 : edge - 1)).scrollIntoView();
  }
  tr.insert(edge, paragraph.create());
  return tr.setSelection(TextSelection.create(tr.doc, edge + 1)).scrollIntoView();
}

/** Arrow keys past a table's first or last row when nothing is beyond it
 *  (the table starts or ends the document): a paragraph to write in. */
export function arrowOut(dir: 1 | -1): Command {
  return (state, dispatch, view) => {
    const at = cellAround(state);
    if (!at || !state.selection.empty) return false;
    if (dir > 0 ? at.row !== at.table.childCount - 1 : at.row !== 0) return false;
    if (view && !view.endOfTextblock(dir > 0 ? "down" : "up")) return false;
    const edge = dir > 0 ? at.pos + at.table.nodeSize : at.pos;
    const $edge = state.doc.resolve(edge);
    if (dir > 0 ? $edge.nodeAfter : $edge.nodeBefore) return false;
    dispatch?.(leave(state.tr, edge, dir));
    return true;
  };
}
