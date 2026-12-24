// What Still says and does differently on Linux than on the Mac
// (ARCHITECTURE.md section 6): shortcut names, the modifier key, and the
// names of the file manager and the secret store.

/** True in the Mac app. */
export const isMac = /Mac/.test(navigator.platform);

/** Finder on the Mac; Linux file managers have no one name. */
export const FILE_MANAGER = isMac ? "Finder" : "Files";

/** Where keys and sign-ins are kept: the Keychain, or the desktop's keyring on Linux. */
export const SECRET_STORE = isMac ? "Keychain" : "keyring";

/** ⌘ on the Mac and Ctrl on Linux, as the menus' CmdOrCtrl shortcuts are. */
export function modKey(e: { metaKey: boolean; ctrlKey: boolean }): boolean {
  return isMac ? e.metaKey : e.ctrlKey;
}

const NAMES: Record<string, string> = { "⌃": "Ctrl", "⌥": "Alt", "⇧": "Shift", "⌘": "Ctrl" };
const ORDER = ["Ctrl", "Alt", "Shift"];

/**
 * Shortcuts written the Mac way anywhere in `text`, such as "⇧⌘X", in Linux
 * words: "Ctrl+Shift+X". On the Mac `text` comes back as it is.
 */
export function keys(text: string, mac = isMac): string {
  if (mac) return text;
  return text.replace(/([⌃⌥⇧⌘]+)(\S)/g, (_, mods: string, key: string) => {
    const names = [...new Set([...mods].map((m) => NAMES[m]))];
    names.sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b));
    return [...names, key === "↩" ? "Enter" : key].join("+");
  });
}
