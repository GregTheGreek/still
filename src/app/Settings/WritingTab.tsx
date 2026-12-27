import type { WritingSettings } from "../../platform/commands";
import { Choice, Row, Toggle, type TabProps } from "./SettingsWindow";
import { keys } from "../../platform/system";

export function WritingTab({ settings, update }: TabProps) {
  const w = settings.writing;
  const set = (patch: Partial<WritingSettings>) => void update({ writing: patch });
  return (
    <div>
      <Row label="Font">
        <Choice
          label="Font"
          value={w.font}
          options={[["mono", "Mono"], ["sans", "Sans"], ["serif", "Serif"]]}
          onChange={(font) => set({ font })}
        />
      </Row>
      <Row label="Text size" hint={keys("⌘+ and ⌘− change it while writing.")}>
        <label className="inline-flex items-center gap-3 pt-1">
          <input
            type="range"
            min={12}
            max={32}
            value={w.size}
            aria-label="Text size"
            onChange={(e) => set({ size: Number(e.target.value) })}
          />
          <span className="w-10 tabular-nums">{w.size} pt</span>
        </label>
      </Row>
      <Row label="Line width">
        <Choice
          label="Line width"
          value={w.width}
          options={[["narrow", "Narrow"], ["medium", "Medium"], ["wide", "Wide"]]}
          onChange={(width) => set({ width })}
        />
      </Row>
      <Row label="Theme">
        <Choice
          label="Theme"
          value={w.theme}
          options={[["system", "System"], ["light", "Light"], ["dark", "Dark"]]}
          onChange={(theme) => set({ theme })}
        />
      </Row>
      <Row label="Cursor">
        <Choice
          label="Cursor"
          value={w.cursor}
          options={[["line", "Line  |"], ["underscore", "Underscore  _"]]}
          onChange={(cursor) => set({ cursor })}
        />
      </Row>
      <Row label="Punctuation" hint="Curly quotes and dashes as you type.">
        <Toggle
          label="Smart quotes and dashes"
          checked={w.smartPunctuation}
          onChange={(smartPunctuation) => set({ smartPunctuation })}
        />
      </Row>
      <Row label="Focus mode" hint={keys("Dims all but what you're writing. ⌘⇧F turns it on and off.")}>
        <Toggle label="Focus mode" checked={w.focus} onChange={(focus) => set({ focus })} />
      </Row>
      <Row label="Typewriter mode" hint={keys("Keeps the line you're typing at one height. ⌘⇧T turns it on and off.")}>
        <Toggle label="Typewriter mode" checked={w.typewriter} onChange={(typewriter) => set({ typewriter })} />
      </Row>
      <Row label="Focus mode highlights">
        <Choice
          label="Focus mode highlights"
          value={w.focusUnit}
          options={[["sentence", "Sentence"], ["paragraph", "Paragraph"]]}
          onChange={(focusUnit) => set({ focusUnit })}
        />
      </Row>
      <Row label="Typewriter line" hint="How far down the window the line you're typing stays.">
        <label className="inline-flex items-center gap-3 pt-1">
          <input
            type="range"
            min={0.2}
            max={0.7}
            step={0.05}
            value={w.typewriterHeight}
            aria-label="Typewriter line height"
            onChange={(e) => set({ typewriterHeight: Number(e.target.value) })}
          />
          <span className="w-10 tabular-nums">{Math.round(w.typewriterHeight * 100)}%</span>
        </label>
      </Row>
    </div>
  );
}
