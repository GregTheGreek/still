// A small EditorHandle over prosemirror-markdown's schema for review tests:
// the review layer depends only on the interface, so its tests don't need
// the real editor.

import { defaultMarkdownParser, defaultMarkdownSerializer } from "prosemirror-markdown";
import { EditorState, TextSelection, type Plugin, type Transaction } from "prosemirror-state";
import { EditorView } from "prosemirror-view";
import { history } from "prosemirror-history";
import type { Block, EditorHandle } from "../editor/editor-handle";

export function testEditor(markdown: string): EditorHandle & { type(text: string): void; caret(pos: number): void } {
  const listeners = new Set<(tr: Transaction) => void>();
  const place = document.createElement("div");
  document.body.append(place);
  const view: EditorView = new EditorView(place, {
    state: EditorState.create({ doc: defaultMarkdownParser.parse(markdown), plugins: [history()] }),
    dispatchTransaction(tr) {
      view.updateState(view.state.apply(tr));
      for (const cb of listeners) cb(tr);
    },
  });
  const blocks = (): Block[] => {
    const out: Block[] = [];
    view.state.doc.forEach((node, offset, index) => {
      const md = defaultMarkdownSerializer.serialize(view.state.doc.type.create(null, node));
      out.push({ id: `b${index}-${md.length}`, kind: node.type.name, markdown: md, from: offset, to: offset + node.nodeSize });
    });
    return out;
  };
  return {
    view,
    markdown: () => defaultMarkdownSerializer.serialize(view.state.doc),
    blocks,
    onChange(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    onIdle: () => () => {},
    addPlugin(plugin: Plugin) {
      view.updateState(view.state.reconfigure({ plugins: [...view.state.plugins, plugin] }));
    },
    replaceBlocks(from, to, md) {
      const content = defaultMarkdownParser.parse(md).content;
      view.dispatch(view.state.tr.replaceWith(from, to, content));
    },
    type(text) {
      view.dispatch(view.state.tr.insertText(text));
    },
    caret(pos) {
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, pos)));
    },
  };
}
