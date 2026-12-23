import { useEffect, useState } from "react";
import { errorMessage, settings as api, type UpdateInfo } from "../../platform/commands";
import { onUpdateAvailable } from "../../platform/events";
import { Button, Row, Toggle, type TabProps } from "./SettingsWindow";

type Check =
  | { state: "idle" }
  | { state: "checking" }
  | { state: "current" }
  | { state: "found"; info: UpdateInfo }
  | { state: "installing" }
  | { state: "installed" }
  | { state: "failed"; message: string };

export function AboutTab({ settings, update, version }: TabProps) {
  const [check, setCheck] = useState<Check>({ state: "idle" });

  useEffect(() => {
    const un = onUpdateAvailable((info) => setCheck({ state: "found", info }));
    return () => void un.then((f) => f());
  }, []);

  const checkNow = async () => {
    setCheck({ state: "checking" });
    try {
      const info = await api.checkForUpdate();
      setCheck(info ? { state: "found", info } : { state: "current" });
    } catch (e) {
      setCheck({ state: "failed", message: errorMessage(e) });
    }
  };

  const install = async () => {
    setCheck({ state: "installing" });
    try {
      await api.installUpdate();
      setCheck({ state: "installed" });
    } catch (e) {
      setCheck({ state: "failed", message: errorMessage(e) });
    }
  };

  return (
    <div>
      <div className="pb-4 text-center">
        <p className="font-serif text-[22px]">Still</p>
        <p className="text-ink-faint">Version {version}</p>
      </div>
      <Row label="Updates" hint="Still contacts the network for updates only when you check or turn this on.">
        <Toggle
          label="Check for updates automatically"
          checked={settings.updates.automatic}
          onChange={(automatic) => void update({ updates: { automatic } })}
        />
        <div className="mt-2 flex items-center gap-3">
          <Button disabled={check.state === "checking" || check.state === "installing"} onClick={() => void checkNow()}>
            Check Now
          </Button>
          {check.state === "checking" && <span className="text-ink-faint">Checking…</span>}
          {check.state === "current" && <span className="text-ink-faint">You have the latest version.</span>}
          {check.state === "installing" && <span className="text-ink-faint">Installing…</span>}
          {check.state === "installed" && <span>Installed. It takes effect the next time Still opens.</span>}
          {check.state === "failed" && <span className="text-ink-faint">{check.message}</span>}
        </div>
        {check.state === "found" && (
          <div className="mt-3 rounded-md bg-ink/5 p-3">
            <p>Still {check.info.version} is available.</p>
            {check.info.notes && <p className="mt-1 whitespace-pre-wrap text-ink/70">{check.info.notes}</p>}
            <div className="mt-2">
              <Button onClick={() => void install()}>Install on Next Launch</Button>
            </div>
          </div>
        )}
      </Row>
      <Row label="License">
        <p className="pt-1 text-ink/80">
          Still is licensed under Apache-2.0. It includes code adapted from Textus (MIT) and the IBM
          Plex fonts (SIL Open Font License 1.1).
        </p>
      </Row>
      <Row label="Dependencies">
        <Dependencies />
      </Row>
    </div>
  );
}

interface Dependency {
  name: string;
  version: string;
  license: string;
}

/** Written into the app bundle at build time by scripts/licenses.mjs. */
interface Licenses {
  npm: Dependency[];
  rust: Dependency[];
  /** Built without cargo, so the Rust crates weren't listed. */
  rustMissing?: boolean;
}

function Dependencies() {
  const [licenses, setLicenses] = useState<Licenses | null | undefined>(undefined);
  useEffect(() => {
    fetch("/licenses.json")
      .then((r) => (r.ok ? r.json() : null))
      .then(setLicenses, () => setLicenses(null));
  }, []);
  if (licenses === undefined) return null;
  if (licenses === null) {
    return <p className="pt-1 text-ink-faint">The list is added when Still is built.</p>;
  }
  const all = [...licenses.npm, ...licenses.rust];
  const counts = new Map<string, number>();
  for (const d of all) counts.set(d.license, (counts.get(d.license) ?? 0) + 1);
  // The most common licenses, then the rest as one line; the full list is below.
  const sorted = [...counts].sort((a, b) => b[1] - a[1]);
  const summary = sorted.slice(0, 4);
  const others = sorted.slice(4).reduce((n, [, c]) => n + c, 0);
  return (
    <div className="pt-1 text-ink/80">
      <p>
        Still ships with {licenses.npm.length} JavaScript packages and {licenses.rust.length} Rust
        crates from other authors:
      </p>
      {licenses.rustMissing && (
        <p className="text-[12px] text-ink-faint">This build was made without Rust, so its crates aren't listed.</p>
      )}
      <ul className="mt-1 text-[12px]">
        {summary.map(([license, n]) => (
          <li key={license}>
            <span className="tabular-nums">{n}</span> under {license}
          </li>
        ))}
        {others > 0 && (
          <li>
            <span className="tabular-nums">{others}</span> under {sorted.length - 4} other licenses
          </li>
        )}
      </ul>
      <details className="mt-2">
        <summary className="cursor-default text-ink">Show every dependency</summary>
        <DependencyList title="JavaScript" items={licenses.npm} />
        <DependencyList title="Rust" items={licenses.rust} />
      </details>
    </div>
  );
}

function DependencyList(props: { title: string; items: Dependency[] }) {
  return (
    <>
      <p className="mt-2 font-medium text-ink">{props.title}</p>
      <table className="w-full text-[12px]">
        <tbody>
          {props.items.map((d) => (
            <tr key={`${d.name}@${d.version}`}>
              <td className="py-px pr-3 font-mono">{d.name}</td>
              <td className="py-px pr-3 text-ink-faint tabular-nums">{d.version}</td>
              <td className="py-px">{d.license}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
