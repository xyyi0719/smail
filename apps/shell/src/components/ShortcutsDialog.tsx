import * as Dialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";

const GROUPS: Array<{ title: string; items: Array<{ keys: string; label: string }> }> = [
  {
    title: "导航",
    items: [
      { keys: "j / ↓", label: "下一封邮件" },
      { keys: "k / ↑", label: "上一封邮件" },
      { keys: "Enter / o", label: "打开当前邮件" },
      { keys: "x", label: "勾选当前邮件" },
      { keys: "Esc", label: "逐层关闭 / 清空" },
    ],
  },
  {
    title: "邮件操作",
    items: [
      { keys: "r", label: "回复" },
      { keys: "a", label: "回复全部" },
      { keys: "f", label: "转发" },
      { keys: "e", label: "归档 / 移动" },
      { keys: "# / Del", label: "删除" },
      { keys: "s", label: "切换星标" },
      { keys: "u", label: "切换已读 / 未读" },
    ],
  },
  {
    title: "写信与全局",
    items: [
      { keys: "c", label: "写新邮件" },
      { keys: "Shift+R", label: "刷新收件箱" },
      { keys: "⌘K / Ctrl+K", label: "聚焦搜索" },
      { keys: "?", label: "快捷键速查" },
    ],
  },
];

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** 快捷键速查弹层（`?` 触发）。 */
export default function ShortcutsDialog({ open, onOpenChange }: Props) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="confirm-overlay" />
        <Dialog.Content
          className="shortcuts-dialog"
          aria-describedby={undefined}
          data-testid="shortcuts-dialog"
        >
          <header className="shortcuts-head">
            <Dialog.Title className="shortcuts-title">键盘快捷键</Dialog.Title>
            <Dialog.Close className="settings-close" aria-label="关闭快捷键速查">
              <X size={16} strokeWidth={2} aria-hidden="true" />
            </Dialog.Close>
          </header>
          <div className="shortcuts-body">
            {GROUPS.map((group) => (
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
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
