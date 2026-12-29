// Stable workspace IDs in the original display order, shared by the bar and
// the workspace editor. Command rendering stays in FormatBar.
export const TOOLBAR_LABELS = {
  heading: "Heading",
  bold: "Bold",
  italic: "Italic",
  strike: "Strikethrough",
  code: "Code",
  link: "Link",
  "bullet-list": "Bullet list",
  "ordered-list": "Numbered list",
  "task-list": "Task list",
  quote: "Quote",
  footnote: "Insert Footnote",
  table: "Table",
} as const;

export type ToolbarItem = keyof typeof TOOLBAR_LABELS;
export const DEFAULT_TOOLBAR: ToolbarItem[] = Object.keys(TOOLBAR_LABELS) as ToolbarItem[];
