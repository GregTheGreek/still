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
        <p className="font-serif text-[22px]">Writer</p>
        <p className="text-ink-faint">Version {version}</p>
      </div>
      <Row label="Updates" hint="Writer contacts the network for updates only when you check or turn this on.">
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
          {check.state === "current" && <span className="text-ink-faint">Writer is up to date.</span>}
          {check.state === "installing" && <span className="text-ink-faint">Installing…</span>}
          {check.state === "installed" && <span>Installed. It takes effect the next time Writer opens.</span>}
          {check.state === "failed" && <span className="text-ink-faint">{check.message}</span>}
        </div>
        {check.state === "found" && (
          <div className="mt-3 rounded-md bg-ink/5 p-3">
            <p>Writer {check.info.version} is available.</p>
            {check.info.notes && <p className="mt-1 whitespace-pre-wrap text-ink/70">{check.info.notes}</p>}
            <div className="mt-2">
              <Button onClick={() => void install()}>Install on Next Launch</Button>
            </div>
          </div>
        )}
      </Row>
      <Row label="License">
        <p className="pt-1 text-ink/80">
          Writer is licensed under Apache-2.0. It includes code adapted from Textus (MIT) and the IBM
          Plex fonts (SIL Open Font License 1.1).
        </p>
      </Row>
    </div>
  );
}
