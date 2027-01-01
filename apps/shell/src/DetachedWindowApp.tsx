import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { emit, listen, type UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import MessageView from "./components/MessageView";
import ComposePanel, { type RedockComposePayload } from "./components/ComposePanel";
import AppLockOverlay from "./components/AppLockOverlay";
import ToastViewport from "./components/ToastViewport";
import { showToast } from "./toast";
import type { Account, Folder, Message } from "./types";

/**
 * 桌面端独立阅读 / 独立写信窗口入口（#38）：
 * - 通过 `?window=reader&accountId=...&folderId=...&uid=...` 或 `?window=compose&accountId=...&draftId=...` 渲染；
 * - 独立维护所属账号与内容，不受主窗口切换账号影响；
 * - 同步响应主窗口应用锁（#37）与邮件删除/状态变更事件（原信被删除时明确提示，不跳转到别的邮件）。
 */
export default function DetachedWindowApp({
  mode,
  params,
}: {
  mode: "reader" | "compose";
  params: URLSearchParams;
}) {
  const accountId = params.get("accountId") ?? "";
  const folderId = params.get("folderId") ?? "";
  const uid = Number(params.get("uid") ?? "0");
  const draftId = params.get("draftId") ?? null;
  const fromAlias = params.get("fromAlias") ?? null;

  const [account, setAccount] = useState<Account | null>(null);
  const [folders, setFolders] = useState<Folder[]>([]);
  const [message, setMessage] = useState<Message | null>(null);
  const [deletedNotice, setDeletedNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [locked, setLocked] = useState(false);

  useEffect(() => {
    let disposed = false;
    let unlistenLock: UnlistenFn | null = null;
    let unlistenSync: UnlistenFn | null = null;

    const loadContext = async () => {
      try {
        const accounts = await invoke<Account[]>("list_accounts");
        if (disposed) return;
        const matched = accounts.find((a) => a.id === accountId) ?? null;
        setAccount(matched);
        if (!matched) {
          setError("找不到该独立窗口对应的邮箱账号。");
          return;
        }
        if (mode === "reader") {
          const [fl, msgs] = await Promise.all([
            invoke<Folder[]>("list_folders", { accountId }),
            invoke<Message[]>("list_messages", { accountId, folderId }),
          ]);
          if (disposed) return;
          setFolders(fl ?? []);
          const target = (msgs ?? []).find((m) => m.uid === uid) ?? null;
          if (!target) {
            setMessage(null);
            setDeletedNotice("原邮件已被删除或移出当前文件夹，已停止显示（不会跳转到其他邮件）。");
          } else {
            setDeletedNotice(null);
            setMessage(target);
          }
        }
      } catch (e) {
        if (!disposed) reportError(String(e));
      }
    };

    void loadContext();

    void listen<{ locked: boolean }>("app://lock-state", (ev) => {
      if (!disposed) setLocked(Boolean(ev.payload?.locked));
    }).then((fn) => {
      unlistenLock = fn;
    });

    if (mode === "reader") {
      void listen("sync://state-changed", () => {
        if (!disposed) void loadContext();
      }).then((fn) => {
        unlistenSync = fn;
      });
    }

    return () => {
      disposed = true;
      unlistenLock?.();
      unlistenSync?.();
    };
  }, [accountId, folderId, uid, mode]);

  const closeSelf = () => {
    void getCurrentWindow().close().catch(() => window.close());
  };

  const handleUnlock = () => {
    setLocked(false);
    void invoke("set_app_lock_state", { locked: false }).catch(() => undefined);
  };

  const reportError = (msg: string) => {
    setError(msg);
    showToast({
      kind: "error",
      text: msg,
      id: "detached-error",
      testId: "detached-error",
    });
  };

  const reportActionError = (msg: string) => {
    showToast({
      kind: "error",
      text: msg,
      id: "detached-action-error",
      testId: "app-error",
    });
  };

  const handleRedockToMain = async (payload: RedockComposePayload): Promise<boolean> => {
    const requestId = `redock-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const redockPayload: RedockComposePayload = {
      ...payload,
      accountId,
      draftId: payload.draftId ?? draftId,
      requestId,
    };
    let unlisten: UnlistenFn | null = null;
    let timer: number | null = null;
    let resolveAck!: (accepted: boolean) => void;
    try {
      const ackPromise = new Promise<boolean>((resolve) => {
        resolveAck = resolve;
        timer = window.setTimeout(() => resolve(false), 15000);
      });
      unlisten = await listen<{ requestId?: string; accepted?: boolean }>(
        "app://redock-compose-result",
        (ev) => {
          if (ev.payload?.requestId === requestId) {
            if (timer !== null) {
              window.clearTimeout(timer);
              timer = null;
            }
            resolveAck(Boolean(ev.payload.accepted));
          }
        },
      );

      // 优先走 Rust 侧双保险跨窗投递（先将主窗置前再 emit_to("main")）；
      // 若单测 mock 未注册该 command 或不支持，则优雅回退到前端 emit。
      let sentViaRust = false;
      try {
        await invoke("redock_compose_to_main", { payload: redockPayload });
        sentViaRust = true;
      } catch {
        sentViaRust = false;
      }
      if (!sentViaRust) {
        await emit("app://redock-compose", redockPayload);
      }

      const accepted = await ackPromise;
      if (accepted) {
        closeSelf();
        return true;
      }
      return false;
    } catch {
      return false;
    } finally {
      if (timer !== null) {
        window.clearTimeout(timer);
      }
      unlisten?.();
    }
  };

  return (
    <main className="app-shell detached-shell" data-testid={`detached-${mode}-window`}>
      {mode === "reader" ? (
        <section className="reader-pane detached-reader-pane" aria-label="独立阅读窗口">
          {deletedNotice ? (
            <div className="reader-empty" data-testid="detached-deleted-notice">
              <p className="reader-empty-title">{deletedNotice}</p>
              <button type="button" className="btn-ghost" onClick={closeSelf}>
                关闭窗口
              </button>
            </div>
          ) : error ? (
            <div className="reader-empty">
              <p className="reader-empty-title">{error}</p>
            </div>
          ) : message && account ? (
            <MessageView
              accountId={account.id}
              folderId={message.folderId}
              folders={folders}
              message={message}
              accountEmail={account.email}
              onBack={closeSelf}
              onError={reportActionError}
              onAttachmentError={reportActionError}
              onToggleSeen={async (m) => {
                const isSeen = (m.flags & 1) !== 0;
                await invoke("set_message_flag", {
                  accountId: account.id,
                  folderId: m.folderId,
                  uid: m.uid,
                  flag: "seen",
                  value: !isSeen,
                }).catch((e) => reportActionError(String(e)));
                setMessage((prev) =>
                  prev ? { ...prev, flags: isSeen ? prev.flags & ~1 : prev.flags | 1 } : prev,
                );
              }}
              onToggleStar={async () => {
                const isFlagged = (message.flags & 2) !== 0;
                await invoke("set_message_flag", {
                  accountId: account.id,
                  folderId: message.folderId,
                  uid: message.uid,
                  flag: "flagged",
                  value: !isFlagged,
                }).catch((e) => reportActionError(String(e)));
                setMessage((prev) =>
                  prev ? { ...prev, flags: isFlagged ? prev.flags & ~2 : prev.flags | 2 } : prev,
                );
              }}
            />
          ) : (
            <div className="reader-empty">
              <p className="reader-empty-title">正在加载邮件…</p>
            </div>
          )}
        </section>
      ) : account ? (
        <ComposePanel
          accountId={account.id}
          accountEmail={account.email}
          seed={fromAlias ? { fromAlias } : null}
          initialDraftId={draftId}
          standalone
          onRedock={handleRedockToMain}
          onClose={closeSelf}
          onSent={() => closeSelf()}
        />
      ) : (
        <div className="reader-empty">
          <p className="reader-empty-title">{error || "正在打开独立写信窗口…"}</p>
        </div>
      )}

      <AppLockOverlay locked={locked} onUnlocked={handleUnlock} />
      <ToastViewport />
    </main>
  );
}
