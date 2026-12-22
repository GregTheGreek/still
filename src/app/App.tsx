// Phase 0 placeholder: an empty writing column. The editor arrives in phase 1.
export function App() {
  return (
    <main className="min-h-screen bg-paper text-ink">
      {/* Leave room for the traffic lights over the transparent title bar. */}
      <div data-tauri-drag-region className="fixed inset-x-0 top-0 h-10" />
      <div className="mx-auto max-w-[64ch] px-6 pt-24 font-mono text-[18px] leading-[1.6]">
        <p className="text-ink-faint">Start writing.</p>
      </div>
    </main>
  );
}
