import { useState } from "react";
import { errorMessage, library } from "../../platform/commands";
import { Button, Row, type TabProps } from "./SettingsWindow";
import { FILE_MANAGER, isMac } from "../../platform/system";

export function LibraryTab({ settings }: TabProps) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const folder = settings.library.folder;

  const move = async () => {
    const chosen = await library.chooseFolder("Choose where your library goes");
    if (!chosen) return;
    setBusy(true);
    setMessage(null);
    try {
      const next = await library.setFolder(chosen);
      setMessage(`Moved. The old folder is in the Trash; your library is now ${next.library.folder}.`);
    } catch (e) {
      setMessage(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <Row
        label="Library folder"
        hint="Every document lives in this folder. Still creates no files of its own in it."
      >
        <p className="break-all pt-1 font-mono text-[12px]">{folder}</p>
        <div className="mt-2 flex gap-2">
          <Button onClick={() => void library.revealInFinder(folder)}>Show in {FILE_MANAGER}</Button>
          <Button disabled={busy} onClick={() => void move()}>
            {busy ? "Moving…" : "Move Library…"}
          </Button>
        </div>
      </Row>
      <Row label="" hint={`Moving copies every file to the new place and checks the copy before the old folder goes to the Trash. Choose a folder ${isMac ? "in iCloud Drive" : "that a sync service such as Nextcloud or Dropbox keeps"} to reach your drafts on other devices.`}>
        {message && <p className="pt-1">{message}</p>}
      </Row>
    </div>
  );
}
