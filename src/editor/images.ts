import type { Node } from "prosemirror-model";
import { Plugin, type Command } from "prosemirror-state";
import type { NodeView } from "prosemirror-view";
import { schema } from "./schema";

/**
 * Images (ARCHITECTURE.md §4). The file keeps `src` as written; the view
 * shows it through `resolve`, which turns a path relative to the document's
 * folder into a URL the webview may load (Tauri's asset protocol).
 */

class ImageView implements NodeView {
  dom: HTMLImageElement;

  constructor(
    private node: Node,
    private resolve: (src: string) => string,
  ) {
    this.dom = document.createElement("img");
    this.render();
  }

  private render() {
    const { src, alt, title } = this.node.attrs;
    this.dom.src = this.resolve(src);
    this.dom.alt = alt ?? "";
    if (title) this.dom.title = title;
    else this.dom.removeAttribute("title");
  }

  update(node: Node) {
    if (node.type !== this.node.type) return false;
    this.node = node;
    this.render();
    return true;
  }
}

/** Remote and data URLs as they are; anything else through `resolve`. */
export function imagesPlugin(resolve: (src: string) => string) {
  const shown = (src: string) => (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(src) ? src : resolve(decodeURI(src)));
  return new Plugin({
    props: { nodeViews: { image: (node) => new ImageView(node, shown) } },
  });
}

/** Inserts an image at the selection, in a paragraph of its own when the
 *  caret is at the start of an empty one. */
export function insertImage(src: string, alt = ""): Command {
  return (state, dispatch) => {
    const node = schema.nodes.image.create({ src: encodeURI(src), alt: alt || null });
    if (!state.selection.$from.parent.inlineContent) return false;
    dispatch?.(state.tr.replaceSelectionWith(node).scrollIntoView());
    return true;
  };
}

/** File names Writer treats as images when they are dropped or pasted. */
export const IMAGE_FILE = /\.(?:png|jpe?g|gif|webp|svg|heic|avif|bmp|tiff?)$/i;
