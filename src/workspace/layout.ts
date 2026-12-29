import type { CSSProperties } from "react";
import type { WritingSettings } from "../platform/commands";
import { contrasting, type Side, type Workspace } from "./model";

// Window-level panels surround the tab. The tab owns the inner rails and
// its own research view. Never move the editor to another parent or key.
export const CUSTOMIZE_WIDTH = 348;
const MIN_PAGE = 360;
export const order = (side: Side, priority: number) => side === "right" ? priority : -priority;

export function windowLayout(workspace: Workspace, viewport: number, customizing: boolean, pinned: boolean, practiceOpen: boolean, practiceWidth: number) {
  const { library, practice } = workspace.panels;
  const inset = customizing && viewport >= 800 ? CUSTOMIZE_WIDTH : 0;
  const width = viewport - inset;
  const dockPractice = practiceOpen && practice.mode === "dock" && width >= practiceWidth + MIN_PAGE;
  const available = width - (dockPractice ? practiceWidth : 0);
  const dockLibrary = pinned && available >= library.width + MIN_PAGE;
  return { inset, width, dockPractice, dockLibrary, page: available - (dockLibrary ? library.width : 0) };
}

export function tabLayout(workspace: Workspace, available: number, outlineOpen: boolean, researchOpen: boolean) {
  const { research, widgets, outline } = workspace.panels;
  let space = available - MIN_PAGE;
  const reserve = (width: number) => {
    if (space < width) return false;
    space -= width;
    return true;
  };
  const researchDocked = researchOpen && research.mode === "dock" && reserve(research.width);
  const widgetOpen = workspace.widgets.length > 0 && widgets.mode !== "hidden";
  const foldedOutline = outlineOpen && !reserve(outline.width);
  const foldedWidgets = widgetOpen && !reserve(widgets.width);
  return { researchDocked, widgetOpen, foldedOutline, foldedWidgets };
}

/** Custom colors are paired; the app's light/dark setting remains the
 * fallback, not a second mutable copy of the workspace. */
export function workspaceStyle(workspace: Workspace): CSSProperties {
  const { paper, ink, accent } = workspace.appearance;
  const { research } = workspace.panels;
  const style: Record<string, string | number> = {
    "--research-width": `${research.width}px`,
    "--research-order": order(research.side, 3),
  };
  if (accent) style["--color-accent"] = accent;
  if (paper && ink) {
    const light = contrasting(paper) === "#000000";
    Object.assign(style, {
      colorScheme: light ? "light" : "dark",
      "--color-paper": paper, "--color-ink": ink,
      "--color-ink-faint": `color-mix(in srgb, ${ink} 68%, ${paper})`,
      "--review-line": `color-mix(in srgb, ${ink} 16%, ${paper})`,
      "--review-card": `color-mix(in srgb, ${ink} 4%, ${paper})`,
      "--review-del": "var(--color-ink-faint)",
      "--review-ins": light ? "#216347" : "#8dd7a1",
      "--review-accent": accent || (light ? "#a45024" : "#f0a17b"),
    });
  }
  return style as CSSProperties;
}
export function typography(workspace: Workspace, writing: WritingSettings) {
  const a = workspace.appearance;
  return {
    font: a.font === "inherit" ? writing.font : a.font,
    size: a.fontSize ?? writing.size,
    width: a.width === "inherit" ? writing.width : a.width,
    lineHeight: a.lineHeight,
    theme: a.theme === "inherit" ? writing.theme : a.theme,
  };
}
