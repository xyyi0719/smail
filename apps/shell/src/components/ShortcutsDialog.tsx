import { useEffect, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { X } from "./icons";
import {
  getResolvedLocale,
  loadAppearance,
  subscribeAppearance,
  type AppearancePrefs,
} from "../appearance";
import { getShortcutCopy } from "../i18n";
import {
  getHoldCloseHint,
  getShortcutGroups,
  isMacPlatform,
} from "../shortcutsPlatform";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  temporary?: boolean;
  mac?: boolean;
}

/** 快捷键速查弹层（`?` 常驻触发，或桌面端长按修饰键临时触发，跟随语言与平台键帽 #67）。 */
export default function ShortcutsDialog({
  open,
  onOpenChange,
  temporary = false,
  mac = isMacPlatform(),
}: Props) {
  const [prefs, setPrefs] = useState<AppearancePrefs>(() => loadAppearance());

  useEffect(
    () =>
      subscribeAppearance(() => {
        setPrefs(loadAppearance());
      }),
    [],
  );

  const locale = getResolvedLocale(prefs);
  const copy = getShortcutCopy(locale, prefs.flagStyle);
  const groups = getShortcutGroups(mac, locale, prefs.flagStyle);

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay
          className={
            temporary ? "confirm-overlay shortcuts-overlay-temp" : "confirm-overlay"
          }
        />
        <Dialog.Content
          className={
            temporary ? "shortcuts-dialog shortcuts-dialog-temp" : "shortcuts-dialog"
          }
          aria-describedby={undefined}
          data-testid="shortcuts-dialog"
          data-temporary={temporary ? "true" : undefined}
        >
          <header className={mac ? "shortcuts-head shortcuts-head-mac" : "shortcuts-head"}>
            {mac && (
              <Dialog.Close
                className="settings-mac-close"
                data-testid="shortcuts-mac-close"
                aria-label={copy.closeLabel}
              >
                <X size={8} strokeWidth={3} aria-hidden="true" />
              </Dialog.Close>
            )}
            <Dialog.Title className="shortcuts-title">{copy.dialogTitle}</Dialog.Title>
            {!mac && (
              <Dialog.Close
                className="settings-close"
                data-testid="shortcuts-close"
                aria-label={copy.closeLabel}
              >
                <X size={16} strokeWidth={2} aria-hidden="true" />
              </Dialog.Close>
            )}
          </header>
          <div className="shortcuts-body">
            {groups.map((group) => (
              <section key={group.title}>
                <h3 className="shortcuts-group-title">{group.title}</h3>
                <ul className="shortcuts-list">
                  {group.items.map((item) => (
                    <li key={item.keys} className="shortcuts-item">
                      <span>{item.label}</span>
                      <kbd>{item.keys}</kbd>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
          {mac && (
            <p className="shortcuts-legend" data-testid="shortcuts-legend">
              {copy.legend}
            </p>
          )}
          {temporary && (
            <p className="shortcuts-hold-hint" data-testid="shortcuts-hold-hint">
              {getHoldCloseHint(mac, locale)}
            </p>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
