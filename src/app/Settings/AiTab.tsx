// The AI tab belongs to the review group (ARCHITECTURE.md sections 7 and 13).
// This placeholder holds its place in the tab bar until that tab lands; it
// receives the same TabProps as the other tabs.
import type { TabProps } from "./SettingsWindow";

export function AiTab(_props: TabProps) {
  return (
    <p className="pt-2 text-ink/70">
      AI is off. Providers, reviewers and memory will be set up here.
    </p>
  );
}
