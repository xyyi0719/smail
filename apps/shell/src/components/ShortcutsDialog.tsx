import * as Dialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";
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

/** 快捷键速查弹层（`?` 常驻触发，或桌面端长按修饰键临时触发）。 */
export default function ShortcutsDialog({
  open,
  onOpenChange,
  temporary = false,
  mac = isMacPlatform(),
}: Props) {
  const groups = getShortcutGroups(mac);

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
                aria-label="关闭快捷键速查"
              >
                <X size={8} strokeWidth={3} aria-hidden="true" />
              </Dialog.Close>
            )}
            <Dialog.Title className="shortcuts-title">键盘快捷键</Dialog.Title>
            {!mac && (
              <Dialog.Close
                className="settings-close"
                data-testid="shortcuts-close"
                aria-label="关闭快捷键速查"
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
          {temporary && (
            <p className="shortcuts-hold-hint" data-testid="shortcuts-hold-hint">
              {getHoldCloseHint(mac)}
            </p>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
