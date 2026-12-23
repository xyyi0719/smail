import { useEffect, useRef } from "react";
import { Folder as FolderIcon } from "lucide-react";
import type { Folder } from "../types";

interface Props {
  folders: Folder[];
  currentFolderId: string | null;
  align?: "left" | "right";
  onSelect: (folder: Folder) => void;
  onClose: () => void;
}

/** 桌面端「移动到文件夹」弹出菜单（z-index: 40）。 */
export default function MoveFolderMenu({
  folders,
  currentFolderId,
  align = "left",
  onSelect,
  onClose,
}: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const targets = folders.filter((folder) => folder.id !== currentFolderId);

  useEffect(() => {
    const onPointerDown = (event: MouseEvent) => {
      if (!ref.current?.contains(event.target as Node)) {
        onClose();
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        onClose();
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [onClose]);

  return (
    <div
      ref={ref}
      className={align === "right" ? "move-popover move-popover-right" : "move-popover"}
      role="menu"
      aria-label="选择目标文件夹"
      data-testid="move-folder-menu"
    >
      <div className="move-popover-label">移动到</div>
      {targets.length === 0 ? (
        <div className="move-popover-empty">没有其他文件夹</div>
      ) : (
        targets.map((folder) => (
          <button
            key={folder.id}
            type="button"
            className="move-popover-item"
            role="menuitem"
            onClick={() => {
              onSelect(folder);
              onClose();
            }}
          >
            <FolderIcon size={14} strokeWidth={1.9} aria-hidden="true" />
            <span>{folder.name}</span>
          </button>
        ))
      )}
    </div>
  );
}
