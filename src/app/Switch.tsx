// An on/off switch in the style of macOS, blue when on. A <button role="switch"> gives it
// focus, Space and Enter for free; wrap it in a <label> to name it, and a
// click on the label text flips it too.

export function Switch(props: { checked: boolean; disabled?: boolean; onChange(on: boolean): void; className?: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={props.checked}
      disabled={props.disabled}
      onClick={() => props.onChange(!props.checked)}
      className={`relative inline-flex h-[16px] w-[28px] shrink-0 items-center rounded-full p-[2px] transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink-faint disabled:opacity-50 motion-reduce:transition-none ${
        props.checked ? "bg-switch-on" : "bg-ink/20"
      } ${props.className ?? ""}`}
    >
      <span
        aria-hidden
        className={`size-[12px] rounded-full bg-white shadow-[0_1px_2px_rgb(0_0_0/0.25)] transition-transform duration-150 motion-reduce:transition-none ${
          props.checked ? "translate-x-[12px]" : ""
        }`}
      />
    </button>
  );
}
