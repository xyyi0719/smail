import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open as openFileDialog } from "@tauri-apps/plugin-dialog";
import {
  ChevronDown,
  Clock,
  ExternalLink,
  Maximize2,
  Minimize2,
  Minus,
  Paperclip,
  Send,
  Type,
  X,
} from "./icons";
import "./ComposePanel.css";
import ConfirmDialog from "./ConfirmDialog";
import RichTextEditor, { htmlToPlainText, textToHtml } from "./RichTextEditor";
import {
  detectMissingAttachment,
  formatSendDelayCountdown,
  getSendDelaySeconds,
} from "../composeGuards";
import {
  addScheduledSend,
  computeSnoozeTimestamp,
  describeSendProtection,
} from "../efficiency";
import {
  loadAliasesForAccount,
  loadDesktopPrefs,
  type EmailAlias,
} from "../preferences";
import { loadContacts } from "../todoAndContacts";
import { dismissToast, showToast } from "../toast";
import type {
  DraftAttachment,
  DraftDetail,
  DraftDto,
  DraftInput,
  SendResult,
} from "../types";
import * as ATTACHMENT_LIMITS from "../attachmentLimits";

/** 回复 / 转发时的预填字段。 */
export interface ComposeSeed {
  to?: string;
  cc?: string;
  subject?: string;
  bodyText?: string;
  /** 回复时匹配到的替身发件地址（#29）。 */
  fromAlias?: string;
  /** 当命中仅转收/未验证替身或无法确认原身份时展示的明确提醒（#29）。 */
  identityWarning?: string;
  /** 若为 true，说明原收件替身不可发信，必须暂停发送直到用户主动切换发件身份（#29）。 */
  identityBlocked?: boolean;
}

export interface ComposeSnapshot {
  to: string;
  cc: string;
  bcc: string;
  subject: string;
  bodyText: string;
  bodyHtml: string;
  attachments: DraftAttachment[];
}

export type ComposeFocusField = "to" | "cc" | "bcc" | "subject" | "body";

/** 独立窗口「放回右栏」时同步给主窗口的完整草稿状态（#96）。 */
export interface RedockComposePayload {
  accountId: string;
  draftId: string | null;
  fromAlias?: string | null;
  mode?: EditorMode;
  form?: ComposeSnapshot;
  selectionStart?: number | null;
  selectionEnd?: number | null;
  focusField?: ComposeFocusField | null;
  requestId?: string;
}

interface Props {
  accountId: string;
  accountEmail: string;
  onClose: () => void;
  /** 发送成功后的回调：默认由外层提示「已发送」并收起浮窗；慢网期间若用户补写了新内容则 keepOpen=true。 */
  onSent?: (text: string, options?: { keepOpen?: boolean }) => void;
  seed?: ComposeSeed | null;
  /** 独立窗口模式下自动加载已有草稿（#38）。 */
  initialDraftId?: string | null;
  /** 独立窗口放回右栏时携带的完整草稿快照（#96）。 */
  initialSnapshot?: RedockComposePayload | null;
  /** 是否运行在独立多窗口中（#38）。 */
  standalone?: boolean;
  /** 桌面端主窗口右栏内嵌模式（#96）。 */
  docked?: boolean;
  /** 独立窗口点击「放回右栏」的回调（#38 / #96）。返回 false 或抛错时保留独立窗口。 */
  onRedock?: (payload: RedockComposePayload) => void | boolean | Promise<boolean>;
  /** 通知外层是否存在未保存改动（#96 现场保护）。 */
  onDirtyChange?: (dirty: boolean) => void;
  /** 外部请求关闭编辑器（如 Escape / 返回键），递增时触发 handleClose（#97）。 */
  closeRequestSeq?: number;
  /** 向外层注册「立即保存草稿」函数，供放回右栏冲突时保存旧草稿（#96）。 */
  registerSaveHandler?: (fn: (() => Promise<string | null>) | null) => void;
  /** 草稿列表变化（如丢弃草稿）后通知外层刷新草稿箱数量（#97）。 */
  onDraftsChanged?: () => void;
}

type ComposeForm = ComposeSnapshot;

type EditorMode = "plain" | "rich";

interface SendOutcome {
  kind: "sent" | "uncertain" | "failed";
  text: string;
  detail: string | null;
  messageId: string | null;
  entryId: string | null;
}

interface PendingConfirm {
  kind: "resend" | "withdraw";
  title: string;
  text: string;
  confirmLabel: string;
  entryId?: string;
}

const AUTOSAVE_DELAY_MS = 800;

const BLOCKED_EXTENSIONS = new Set([
  "exe", "bat", "cmd", "com", "scr", "msi", "js", "vbs", "jar",
  "ps1", "sh", "app", "dmg", "pkg", "pif", "cpl", "hta",
]);

const EMPTY_FORM: ComposeForm = {
  to: "",
  cc: "",
  bcc: "",
  subject: "",
  bodyText: "",
  bodyHtml: "",
  attachments: [],
};

const ADDRESS_SPLIT = /[,;，；\s]+/;

function parseAddresses(text: string): string[] {
  return text
    .split(ADDRESS_SPLIT)
    .map((one) => one.trim())
    .filter((one) => one !== "");
}

function addressWarnings(text: string): string[] {
  const trimmed = text.trim();
  if (trimmed === "") return [];
  const warnings: string[] = [];
  if (/\s/.test(trimmed)) {
    warnings.push("地址之间有空白：空白也会被当成分隔符");
  }
  if (trimmed.split(/[,;，；]/).some((piece) => piece.trim() === "")) {
    warnings.push("有空的地址项，可能多打了逗号");
  }
  for (const token of parseAddresses(trimmed)) {
    if (!token.includes("@")) {
      warnings.push(`「${token}」缺少 @，可能不是有效的邮箱地址`);
    }
  }
  return warnings;
}

function baseName(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

function extensionOf(name: string): string {
  const base = baseName(name);
  const dot = base.lastIndexOf(".");
  if (dot <= 0 || dot === base.length - 1) return "";
  return base.slice(dot + 1).toLowerCase();
}

function checkAttachmentLimits(attachments: DraftAttachment[]): string | null {
  const limits = ATTACHMENT_LIMITS.limits();
  if (!limits) return null;
  const labels = ATTACHMENT_LIMITS.limitLabels(limits);
  if (attachments.length > limits.maxAttachmentsPerMessage) {
    return `一封信最多 ${labels.count}附件，现在有 ${attachments.length} 个`;
  }
  const tooBig = attachments.find((one) => one.size > limits.maxAttachmentBytes);
  if (tooBig) {
    return `附件「${tooBig.name}」超过单个附件上限（${labels.single}）`;
  }
  const total = attachments.reduce((sum, one) => sum + one.size, 0);
  if (total > limits.maxTotalAttachmentBytes) {
    return `附件总大小超过上限（${labels.total}）`;
  }
  return null;
}

function attachmentHintText(): string {
  const limits = ATTACHMENT_LIMITS.limits();
  if (!limits) return "附件的大小与个数以保存时后端的校验为准。";
  const labels = ATTACHMENT_LIMITS.limitLabels(limits);
  return `单个附件不超过 ${labels.single}，最多 ${labels.count}，合计不超过 ${labels.total}。`;
}

function isEmptyForm(form: ComposeForm): boolean {
  return (
    form.to.trim() === "" &&
    form.cc.trim() === "" &&
    form.bcc.trim() === "" &&
    form.subject.trim() === "" &&
    form.bodyText.trim() === "" &&
    form.bodyHtml.trim() === "" &&
    form.attachments.length === 0
  );
}

function buildDraft(
  accountId: string,
  form: ComposeForm,
  mode: EditorMode,
  id: string | null,
  fromAlias?: string | null,
): DraftInput {
  const rich = mode === "rich";
  return {
    accountId,
    ...(id === null ? {} : { id }),
    to: parseAddresses(form.to),
    cc: parseAddresses(form.cc),
    bcc: parseAddresses(form.bcc),
    subject: form.subject,
    bodyText: rich ? htmlToPlainText(form.bodyHtml) : form.bodyText,
    bodyHtml: rich ? form.bodyHtml : null,
    attachments: form.attachments,
    ...(fromAlias ? { fromAlias } : {}),
  };
}

function describeSendResult(result: SendResult): SendOutcome {
  switch (result.state) {
    case "sent":
      return {
        kind: "sent",
        text: "已发送",
        detail: result.detail || null,
        messageId: result.messageId,
        entryId: result.entryId ?? null,
      };
    case "uncertain":
      return {
        kind: "uncertain",
        text: "发送结果不确定：服务器没有确认，这封信可能已经发出去了，不要重复发送",
        detail: result.detail || null,
        messageId: result.messageId,
        entryId: result.entryId ?? null,
      };
    case "failed":
      return {
        kind: "failed",
        text: "发送失败",
        detail: result.detail || null,
        messageId: result.messageId,
        entryId: result.entryId ?? null,
      };
    default:
      return {
        kind: "failed",
        text: "发送失败：后端返回了不认识的状态",
        detail: null,
        messageId: null,
        entryId: null,
      };
  }
}

function formatTime(ts: number): string {
  const date = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function formatDateTime(ts: number): string {
  const date = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function resendConfirm(entryId: string): PendingConfirm {
  return {
    kind: "resend",
    entryId,
    title: "确认再发一次？",
    text: "服务器没有确认这封信有没有送到。再发一次会把原来这封原样再提交一遍：如果对方其实已经收到了第一封，他会收到两封。",
    confirmLabel: "确认再发一次",
  };
}

function withdrawConfirm(entryId: string): PendingConfirm {
  return {
    kind: "withdraw",
    entryId,
    title: "确认撤回来改？",
    text: "把这封信撤回来，变成可以继续编辑的草稿。如果对方其实已经收到了它，你改完再发就会变成两封。",
    confirmLabel: "确认撤回来",
  };
}

function isMacDesktop(): boolean {
  if (typeof navigator === "undefined") return false;
  const platform =
    (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform ??
    navigator.platform ??
    navigator.userAgent ??
    "";
  return /mac/i.test(platform);
}

/**
 * 写信浮层（Gmail 现代精简风）：
 * - 固定标题栏（标题 + 草稿切换 + 最小化/放大 + 关闭；macOS 控制按钮位于左上角）
 * - 可滚动主体（无框底线输入、Cc/Bcc 按需展开、正文、附件、发送结果/安全确认）
 * - 固定底部动作条（发送 + 纯/富文本 + 附件 + 自动保存时间），彻底根治内容裁切
 */
function ComposePanel({
  accountId,
  accountEmail,
  onClose,
  onSent,
  seed = null,
  initialDraftId = null,
  initialSnapshot = null,
  standalone = false,
  docked = false,
  onRedock,
  onDirtyChange,
  closeRequestSeq = 0,
  registerSaveHandler,
  onDraftsChanged,
}: Props) {
  const [aliases, setAliases] = useState<EmailAlias[]>(() =>
    loadAliasesForAccount(accountId),
  );
  const [selectedFromAlias, setSelectedFromAlias] = useState<string>(() => {
    if (initialSnapshot?.fromAlias !== undefined && initialSnapshot?.fromAlias !== null) {
      return initialSnapshot.fromAlias;
    }
    if (seed?.fromAlias) return seed.fromAlias;
    const def = loadAliasesForAccount(accountId).find(
      (a) => a.isDefault && a.status === "send_receive",
    );
    return def ? def.email : "";
  });
  const [identityBlocked, setIdentityBlocked] = useState<boolean>(() =>
    Boolean(seed?.identityBlocked),
  );
  const [identityWarning, setIdentityWarning] = useState<string | null>(
    () => seed?.identityWarning ?? null,
  );
  useEffect(() => {
    const list = loadAliasesForAccount(accountId);
    setAliases(list);
    if (initialSnapshot?.fromAlias !== undefined && initialSnapshot?.fromAlias !== null) {
      setSelectedFromAlias(initialSnapshot.fromAlias);
    } else if (seed?.fromAlias) {
      setSelectedFromAlias(seed.fromAlias);
    } else {
      const def = list.find((a) => a.isDefault && a.status === "send_receive");
      setSelectedFromAlias(def ? def.email : "");
    }
    setIdentityBlocked(Boolean(seed?.identityBlocked));
    setIdentityWarning(seed?.identityWarning ?? null);
  }, [accountId, seed, initialSnapshot]);
  const macDesktop = isMacDesktop();
  const [contacts] = useState(() => loadContacts());
  const [form, setForm] = useState<ComposeForm>(() => ({
    ...EMPTY_FORM,
    ...(seed ?? {}),
    ...(initialSnapshot?.form ?? {}),
  }));
  const [mode, setMode] = useState<EditorMode>(() => initialSnapshot?.mode ?? "plain");
  const [showCc, setShowCc] = useState(() => {
    if (initialSnapshot?.form) return initialSnapshot.form.cc.trim() !== "";
    return Boolean(seed?.cc && seed.cc.trim() !== "");
  });
  const [showBcc, setShowBcc] = useState(() =>
    Boolean(initialSnapshot?.form && initialSnapshot.form.bcc.trim() !== ""),
  );
  const [draftsOpen, setDraftsOpen] = useState(false);
  const [minimized, setMinimized] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [closeConfirmOpen, setCloseConfirmOpen] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const [discardError, setDiscardError] = useState<string | null>(null);
  const [scheduleMenuOpen, setScheduleMenuOpen] = useState(false);
  const [compactToolbar, setCompactToolbar] = useState(false);
  /** #41：桌面端拖动标题栏后的浮窗自定义位置（最小化/放大还原后保持该位置）。 */
  const [dragPos, setDragPos] = useState<{ left: number; top: number } | null>(null);
  const [draggingPanel, setDraggingPanel] = useState(false);
  const panelRef = useRef<HTMLElement | null>(null);
  const actionsRef = useRef<HTMLDivElement | null>(null);
  const scheduleWrapRef = useRef<HTMLDivElement | null>(null);
  const toInputRef = useRef<HTMLInputElement | null>(null);
  const ccInputRef = useRef<HTMLInputElement | null>(null);
  const bccInputRef = useRef<HTMLInputElement | null>(null);
  const subjectInputRef = useRef<HTMLInputElement | null>(null);
  const bodyTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const panelDragRef = useRef<{
    startX: number;
    startY: number;
    origLeft: number;
    origTop: number;
    width: number;
    height: number;
  } | null>(null);

  const [sent, setSent] = useState(false);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [savingDraft, setSavingDraft] = useState(false);
  const [sending, setSending] = useState(false);
  const [missingAttKeyword, setMissingAttKeyword] = useState<string | null>(null);
  const [pendingDelayLeft, setPendingDelayLeft] = useState<number | null>(null);
  const [outcome, setOutcome] = useState<SendOutcome | null>(null);
  const [pendingUncertain, setPendingUncertain] = useState<string[]>([]);
  const [drafts, setDrafts] = useState<DraftDto[]>([]);
  const [draftsLoading, setDraftsLoading] = useState(true);
  const [activeDraftId, setActiveDraftId] = useState<string | null>(null);
  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirm | null>(null);

  const setFormError = useCallback((msg: string | null) => {
    if (msg) {
      showToast({
        kind: "error",
        text: msg,
        id: "compose-error",
        testId: "compose-error",
      });
    } else {
      dismissToast("compose-error");
    }
  }, []);

  const setDraftsError = useCallback((msg: string | null) => {
    if (msg) {
      showToast({
        kind: "error",
        text: msg,
        id: "compose-drafts-error",
        testId: "compose-drafts-error",
      });
    } else {
      dismissToast("compose-drafts-error");
    }
  }, []);

  const setAttachmentNotice = useCallback((msg: string | null) => {
    if (msg) {
      showToast({
        kind: "error",
        text: msg,
        id: "compose-attachment-notice",
        testId: "compose-attachment-notice",
      });
    } else {
      dismissToast("compose-attachment-notice");
    }
  }, []);

  const draftIdRef = useRef<string | null>(initialSnapshot?.draftId ?? initialDraftId ?? null);
  const skipAutosaveRef = useRef(0);
  const sizeProbeRef = useRef("");
  const lastEditedRef = useRef<EditorMode>(initialSnapshot?.mode ?? "plain");
  /** 每次用户编辑或增删附件递增，用于识别「发送请求在途期间用户又补写了新内容」。 */
  const editRevisionRef = useRef(0);
  const delayTimerRef = useRef<number | null>(null);
  const autosaveTimerRef = useRef<number | null>(null);
  const inFlightSaveRef = useRef<Promise<string | null> | null>(null);
  const discardedRef = useRef(false);
  const prevCloseSeqRef = useRef(closeRequestSeq);

  const cancelDelayedSend = useCallback(() => {
    if (delayTimerRef.current !== null) {
      window.clearInterval(delayTimerRef.current);
      delayTimerRef.current = null;
    }
    setPendingDelayLeft(null);
  }, []);

  useEffect(() => () => cancelDelayedSend(), [cancelDelayedSend]);

  // #41：标题栏指针拖动移动写信浮窗（不移动主窗口），并在主窗口缩小时自动钳回可见区域。
  useEffect(() => {
    const clampPos = (left: number, top: number, width: number, height: number) => {
      const pad = 8;
      const maxLeft = Math.max(pad, window.innerWidth - width - pad);
      const maxTop = Math.max(pad, window.innerHeight - height - pad);
      return {
        left: Math.min(Math.max(pad, left), maxLeft),
        top: Math.min(Math.max(pad, top), maxTop),
      };
    };

    const onPointerMove = (event: globalThis.PointerEvent) => {
      const drag = panelDragRef.current;
      if (!drag) return;
      const next = clampPos(
        drag.origLeft + (event.clientX - drag.startX),
        drag.origTop + (event.clientY - drag.startY),
        drag.width,
        drag.height,
      );
      setDragPos(next);
    };

    const stopDrag = () => {
      if (!panelDragRef.current) return;
      panelDragRef.current = null;
      setDraggingPanel(false);
    };

    const onResize = () => {
      setDragPos((prev) => {
        if (!prev) return prev;
        const rect = panelRef.current?.getBoundingClientRect();
        const width = rect && rect.width > 0 ? rect.width : Math.min(560, window.innerWidth - 32);
        const height = rect && rect.height > 0 ? rect.height : Math.min(600, window.innerHeight - 32);
        return clampPos(prev.left, prev.top, width, height);
      });
    };

    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", stopDrag);
    window.addEventListener("pointercancel", stopDrag);
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", stopDrag);
      window.removeEventListener("pointercancel", stopDrag);
      window.removeEventListener("resize", onResize);
    };
  }, []);

  // #95：观测底栏实际宽度，窄宽时自动收敛低频工具为图标+提示、简写自动保存状态。
  useEffect(() => {
    const el = actionsRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const updateCompact = (width: number) => {
      if (width <= 0) return;
      setCompactToolbar(width < 520);
    };
    updateCompact(el.getBoundingClientRect().width);
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry) updateCompact(entry.contentRect.width);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [minimized]);

  // #95：定时发送菜单点击外部或按 Escape 时收起。
  useEffect(() => {
    if (!scheduleMenuOpen) return;
    const onPointerDown = (event: globalThis.PointerEvent) => {
      if (!scheduleWrapRef.current?.contains(event.target as Node)) {
        setScheduleMenuOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setScheduleMenuOpen(false);
      }
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [scheduleMenuOpen]);

  const handleHeadPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (docked || standalone || minimized || expanded || event.button !== 0) return;
    if (typeof window !== "undefined" && window.innerWidth <= 760) return;
    if ((event.target as HTMLElement | null)?.closest("button, input, a")) return;
    const el = panelRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const fallbackW = Math.min(560, Math.max(320, window.innerWidth - 32));
    const fallbackH = Math.min(600, Math.max(320, window.innerHeight - 32));
    const width = rect.width > 0 ? rect.width : fallbackW;
    const height = rect.height > 0 ? rect.height : fallbackH;
    const origLeft =
      dragPos?.left ??
      (rect.width > 0 ? rect.left : Math.max(8, Math.round((window.innerWidth - width) / 2)));
    const origTop =
      dragPos?.top ??
      (rect.height > 0 ? rect.top : Math.max(8, Math.round((window.innerHeight - height) / 2)));
    panelDragRef.current = {
      startX: event.clientX,
      startY: event.clientY,
      origLeft,
      origTop,
      width,
      height,
    };
    setDraggingPanel(true);
  };

  const refreshDrafts = useCallback(async () => {
    setDraftsLoading(true);
    try {
      const list = await invoke<DraftDto[]>("list_drafts", { accountId });
      setDrafts(list);
      setDraftsError(null);
    } catch (e) {
      setDraftsError(`拉取草稿列表失败：${String(e)}`);
    } finally {
      setDraftsLoading(false);
    }
  }, [accountId]);

  useEffect(() => {
    void refreshDrafts();
  }, [refreshDrafts]);

  const refreshAttachmentSizes = useCallback(
    async (id: string, attachments: DraftAttachment[]) => {
      if (!attachments.some((one) => one.size === 0)) return;
      const signature = attachments.map((one) => `${one.path}|${one.name}`).join(",");
      if (signature === sizeProbeRef.current) return;
      sizeProbeRef.current = signature;
      try {
        const detail = await invoke<DraftDetail>("get_draft", { id });
        setForm((prev) => ({
          ...prev,
          attachments: prev.attachments.map((attachment) => {
            const found = detail.attachments.find(
              (one) =>
                one.name === attachment.name &&
                (one.path === attachment.path || one.path === ""),
            );
            if (!found || found.size <= 0) return attachment;
            return {
              ...attachment,
              size: found.size,
              mime: found.mime || attachment.mime,
            };
          }),
        }));
      } catch {
        // 拿不到就交给后端校验。
      }
    },
    [],
  );

  const persistDraft = useCallback(
    async (snapshot: ComposeForm, overrideMode?: EditorMode, overrideAlias?: string): Promise<string | null> => {
      if (discardedRef.current) return null;
      setSavingDraft(true);
      const effectiveMode = overrideMode ?? mode;
      const effectiveAlias = overrideAlias !== undefined ? overrideAlias : selectedFromAlias;
      const savePromise = (async (): Promise<string | null> => {
        try {
          const dto = await invoke<DraftDto>("save_draft", {
            draft: buildDraft(
              accountId,
              snapshot,
              effectiveMode,
              draftIdRef.current,
              effectiveAlias || null,
            ),
          });
          if (discardedRef.current) {
            // #97：若用户在保存请求在途期间已点击「丢弃草稿」，立即清理刚落库的残留草稿且绝不复活本地状态。
            void invoke("delete_draft", { id: dto.id }).catch(() => undefined);
            return dto.id;
          }
          const isNew = dto.id !== draftIdRef.current;
          draftIdRef.current = dto.id;
          setActiveDraftId(dto.id);
          setSavedAt(formatTime(Date.now()));
          setFormError(null);
          if (isNew) {
            void refreshDrafts();
            onDraftsChanged?.();
          }
          void refreshAttachmentSizes(dto.id, snapshot.attachments);
          return dto.id;
        } catch (e) {
          if (!discardedRef.current) {
            setFormError(`自动保存草稿失败：${String(e)}`);
          }
          return null;
        } finally {
          setSavingDraft(false);
        }
      })();
      inFlightSaveRef.current = savePromise;
      try {
        return await savePromise;
      } finally {
        if (inFlightSaveRef.current === savePromise) {
          inFlightSaveRef.current = null;
        }
      }
    },
    [accountId, mode, selectedFromAlias, refreshDrafts, refreshAttachmentSizes, onDraftsChanged],
  );

  useEffect(() => {
    if (sent || outcome?.kind === "uncertain" || discardedRef.current) return;
    if (isEmptyForm(form)) return;
    if (skipAutosaveRef.current > 0) {
      skipAutosaveRef.current -= 1;
      return;
    }
    const timer = window.setTimeout(() => {
      autosaveTimerRef.current = null;
      void persistDraft(form);
    }, AUTOSAVE_DELAY_MS);
    autosaveTimerRef.current = timer;
    return () => {
      window.clearTimeout(timer);
      if (autosaveTimerRef.current === timer) {
        autosaveTimerRef.current = null;
      }
    };
  }, [form, sent, outcome, persistDraft]);

  const update = useCallback(
    <K extends keyof ComposeForm>(key: K, value: ComposeForm[K]) => {
      editRevisionRef.current += 1;
      setForm((prev) => ({ ...prev, [key]: value }));
    },
    [],
  );

  const handlePlainChange = useCallback((text: string) => {
    editRevisionRef.current += 1;
    lastEditedRef.current = "plain";
    setForm((prev) => ({ ...prev, bodyText: text }));
  }, []);

  const handleRichChange = useCallback((html: string) => {
    editRevisionRef.current += 1;
    lastEditedRef.current = "rich";
    setForm((prev) => ({ ...prev, bodyHtml: html }));
  }, []);

  const switchMode = useCallback(
    (next: EditorMode) => {
      if (next === mode) return;
      setForm((prev) => {
        if (next === "rich") {
          const html =
            lastEditedRef.current === "rich" && prev.bodyHtml !== ""
              ? prev.bodyHtml
              : textToHtml(prev.bodyText);
          return { ...prev, bodyHtml: html };
        }
        const text =
          lastEditedRef.current === "plain" && prev.bodyText !== ""
            ? prev.bodyText
            : htmlToPlainText(prev.bodyHtml);
        return { ...prev, bodyText: text };
      });
      setMode(next);
    },
    [mode],
  );

  const openDraft = useCallback(async (id: string) => {
    try {
      const detail = await invoke<DraftDetail>("get_draft", { id });
      discardedRef.current = false;
      setDiscardError(null);
      draftIdRef.current = detail.id;
      setActiveDraftId(detail.id);
      setSent(false);
      setOutcome(null);
      setFormError(null);
      setAttachmentNotice(null);
      const hasHtml = detail.bodyHtml !== null && detail.bodyHtml !== "";
      setMode(hasHtml ? "rich" : "plain");
      lastEditedRef.current = hasHtml ? "rich" : "plain";
      setShowCc(detail.cc.length > 0);
      setShowBcc(detail.bcc.length > 0);
      setForm({
        to: detail.to.join(", "),
        cc: detail.cc.join(", "),
        bcc: detail.bcc.join(", "),
        subject: detail.subject,
        bodyText: detail.bodyText,
        bodyHtml: detail.bodyHtml ?? "",
        attachments: detail.attachments.map((one) => ({ ...one })),
      });
      setDraftsOpen(false);
      skipAutosaveRef.current = 1;
      sizeProbeRef.current = detail.attachments
        .map((one) => `${one.path}|${one.name}`)
        .join(",");
    } catch (e) {
      setFormError(`打开草稿失败：${String(e)}`);
    }
  }, []);

  // #96：接收来自独立窗口「放回右栏」的完整快照（含发件身份、纯/富文本模式、正文与光标选区）。
  useEffect(() => {
    if (!initialSnapshot?.form) return;
    discardedRef.current = false;
    setDiscardError(null);
    draftIdRef.current = initialSnapshot.draftId ?? null;
    setActiveDraftId(initialSnapshot.draftId ?? null);
    setSent(false);
    setOutcome(null);
    setFormError(null);
    setAttachmentNotice(null);
    const nextMode = initialSnapshot.mode ?? (initialSnapshot.form.bodyHtml ? "rich" : "plain");
    setMode(nextMode);
    lastEditedRef.current = nextMode;
    setShowCc(initialSnapshot.form.cc.trim() !== "");
    setShowBcc(initialSnapshot.form.bcc.trim() !== "");
    if (initialSnapshot.fromAlias !== undefined && initialSnapshot.fromAlias !== null) {
      setSelectedFromAlias(initialSnapshot.fromAlias);
    }
    setForm({
      ...initialSnapshot.form,
      attachments: initialSnapshot.form.attachments.map((one) => ({ ...one })),
    });
    setDraftsOpen(false);
    skipAutosaveRef.current = 1;
    sizeProbeRef.current = initialSnapshot.form.attachments
      .map((one) => `${one.path}|${one.name}`)
      .join(",");

    const field = initialSnapshot.focusField;
    const selStart = initialSnapshot.selectionStart;
    const selEnd = initialSnapshot.selectionEnd;
    if (field) {
      window.setTimeout(() => {
        const el =
          field === "to"
            ? toInputRef.current
            : field === "cc"
              ? ccInputRef.current
              : field === "bcc"
                ? bccInputRef.current
                : field === "subject"
                  ? subjectInputRef.current
                  : bodyTextareaRef.current;
        if (!el) return;
        el.focus();
        if (
          typeof selStart === "number" &&
          typeof selEnd === "number" &&
          typeof el.setSelectionRange === "function"
        ) {
          try {
            el.setSelectionRange(selStart, selEnd);
          } catch {
            // 部分浏览器输入类型不支持 setSelectionRange
          }
        }
      }, 0);
    }
  }, [initialSnapshot]);

  useEffect(() => {
    if (initialSnapshot?.form) return;
    if (initialDraftId) {
      void openDraft(initialDraftId);
    }
  }, [initialDraftId, initialSnapshot, openDraft]);

  const startNewDraft = useCallback(() => {
    discardedRef.current = false;
    setDiscardError(null);
    draftIdRef.current = null;
    setActiveDraftId(null);
    setForm(EMPTY_FORM);
    setShowCc(false);
    setShowBcc(false);
    setMode("plain");
    lastEditedRef.current = "plain";
    setSent(false);
    setOutcome(null);
    setFormError(null);
    setAttachmentNotice(null);
    setDraftsOpen(false);
    sizeProbeRef.current = "";
    skipAutosaveRef.current = 1;
  }, []);

  const handlePickFiles = useCallback(async () => {
    setAttachmentNotice(null);
    let picked: string[] | string | null;
    try {
      picked = await openFileDialog({ multiple: true, title: "选择附件" } as const);
    } catch (e) {
      setAttachmentNotice(`打不开文件选择框：${String(e)}`);
      return;
    }
    const paths = picked === null ? [] : Array.isArray(picked) ? picked : [picked];
    if (paths.length === 0) return;
    const blocked = paths
      .map((path) => baseName(path))
      .filter((name) => BLOCKED_EXTENSIONS.has(extensionOf(name)));
    if (blocked.length > 0) {
      setAttachmentNotice(`不能添加可执行文件或脚本：${blocked.join("、")}`);
      return;
    }
    const added: DraftAttachment[] = paths.map((path) => ({
      name: baseName(path),
      mime: "",
      size: 0,
      path,
    }));
    const problem = checkAttachmentLimits([...form.attachments, ...added]);
    if (problem !== null) {
      setAttachmentNotice(problem);
      return;
    }
    editRevisionRef.current += 1;
    setForm((prev) => ({ ...prev, attachments: [...prev.attachments, ...added] }));
  }, [form.attachments]);

  const removeAttachment = useCallback((index: number) => {
    editRevisionRef.current += 1;
    setForm((prev) => ({
      ...prev,
      attachments: prev.attachments.filter((_, i) => i !== index),
    }));
  }, []);

  const executeSend = useCallback(
    async (options: { fresh?: boolean } = {}) => {
      cancelDelayedSend();
      const fresh = options.fresh === true;
      if (identityBlocked) {
        setFormError(
          identityWarning ||
            "当前原收件替身地址不可发信，已暂停发送。请在「发件人」处手动确认或切换为可收发的身份后再发。",
        );
        return;
      }
      const draft = buildDraft(
        accountId,
        form,
        mode,
        fresh ? null : draftIdRef.current,
        selectedFromAlias || null,
      );
      if (draft.to.length + draft.cc.length + draft.bcc.length === 0) {
        setFormError("至少要一个收件人");
        setOutcome(null);
        return;
      }

      const sentRevision = editRevisionRef.current;
      setSending(true);
      setFormError(null);
      setOutcome(null);
      const liveEnabled = loadDesktopPrefs().liveActivityEnabled;
      const sendStartMs = Date.now();
      let liveTimer: number | null = null;
      if (liveEnabled) {
        liveTimer = window.setTimeout(() => {
          void invoke("update_live_activity_status", {
            phase: "sending",
            text: "正在发送…",
            tooltip: "Smail · 正在发送邮件",
          }).catch(() => undefined);
        }, 350);
      }
      if (fresh) {
        draftIdRef.current = null;
        setActiveDraftId(null);
      }
      try {
        const result = await invoke<SendResult>("send_message", { draft });
        if (liveTimer !== null) window.clearTimeout(liveTimer);
        if (result.state === "sent") {
          if (liveEnabled && Date.now() - sendStartMs >= 350) {
            void invoke("update_live_activity_status", {
              phase: "sent",
              text: "已发送",
              tooltip: "Smail · 邮件已发送",
            }).catch(() => undefined);
            window.setTimeout(() => {
              void invoke("update_live_activity_status", {
                phase: "idle",
                text: "状态：就绪",
                tooltip: "Smail",
              }).catch(() => undefined);
            }, 3000);
          }
          draftIdRef.current = null;
          setActiveDraftId(null);
          setSavedAt(null);
          void refreshDrafts();
          if (editRevisionRef.current !== sentRevision) {
            // 发送等待期间用户补写了新内容：不关闭浮窗、不锁定编辑，转为新的未保存草稿继续受保护。
            setSent(false);
            setOutcome(null);
            onSent?.("原邮件已发送；发送期间补充的内容已保留为新草稿", { keepOpen: true });
          } else {
            setSent(true);
            setOutcome(null);
            if (onSent) {
              onSent("已发送");
            } else {
              onClose();
            }
          }
        } else if (result.state === "uncertain") {
          setOutcome(describeSendResult(result));
          draftIdRef.current = result.entryId;
          setActiveDraftId(result.entryId);
          setPendingUncertain((prev) =>
            prev.includes(result.entryId) ? prev : [...prev, result.entryId],
          );
          if (liveEnabled) {
            void invoke("update_live_activity_status", {
              phase: "send_uncertain",
              text: "发送结果未确认",
              tooltip: "Smail · 发送结果未确认，请回到应用核对",
            }).catch(() => undefined);
          }
        } else {
          setOutcome(describeSendResult(result));
          if (liveEnabled) {
            void invoke("update_live_activity_status", {
              phase: "send_failed",
              text: "发送失败",
              tooltip: "Smail · 邮件发送失败",
            }).catch(() => undefined);
          }
        }
      } catch (e) {
        if (liveTimer !== null) window.clearTimeout(liveTimer);
        if (liveEnabled) {
          void invoke("update_live_activity_status", {
            phase: "send_failed",
            text: "发送失败",
            tooltip: "Smail · 邮件发送失败",
          }).catch(() => undefined);
        }
        setOutcome({
          kind: "failed",
          text: "发送失败",
          detail: String(e),
          messageId: null,
          entryId: null,
        });
      } finally {
        setSending(false);
      }
    },
    [accountId, form, mode, selectedFromAlias, identityBlocked, identityWarning, refreshDrafts, onSent, onClose, cancelDelayedSend],
  );

  const handleSend = useCallback(
    (options: { fresh?: boolean; skipAttachmentCheck?: boolean; skipDelay?: boolean } = {}) => {
      const draft = buildDraft(
        accountId,
        form,
        mode,
        options.fresh ? null : draftIdRef.current,
        selectedFromAlias || null,
      );
      if (identityBlocked) {
        setFormError(
          identityWarning ||
            "原收件替身地址不可发信，已暂停发送。请先切换发件身份。",
        );
        setOutcome(null);
        return;
      }
      if (draft.to.length + draft.cc.length + draft.bcc.length === 0) {
        setFormError("至少要一个收件人");
        setOutcome(null);
        return;
      }

      if (!options.skipAttachmentCheck) {
        const plainBody =
          mode === "rich" ? htmlToPlainText(form.bodyHtml) : form.bodyText;
        const missing = detectMissingAttachment(
          form.subject,
          plainBody,
          form.attachments.length,
        );
        if (missing) {
          setMissingAttKeyword(missing);
          return;
        }
      }

      const delay = getSendDelaySeconds();
      if (delay > 0 && !options.skipDelay) {
        cancelDelayedSend();
        setPendingDelayLeft(delay);
        let left = delay;
        delayTimerRef.current = window.setInterval(() => {
          left -= 1;
          if (left <= 0) {
            cancelDelayedSend();
            void executeSend(options);
          } else {
            setPendingDelayLeft(left);
          }
        }, 1000);
        return;
      }

      void executeSend(options);
    },
    [accountId, form, mode, selectedFromAlias, identityBlocked, identityWarning, cancelDelayedSend, executeSend],
  );

  const confirmWithdraw = useCallback(
    async (entryId: string) => {
      setPendingConfirm(null);
      try {
        const ok = await invoke<boolean>("withdraw_draft", { entryId });
        if (!ok) {
          setFormError("撤不回来：这封信的状态已经变了");
          return;
        }
        draftIdRef.current = entryId;
        setActiveDraftId(entryId);
        setPendingUncertain((prev) => prev.filter((one) => one !== entryId));
        setOutcome((prev) => (prev?.entryId === entryId ? null : prev));
        setSent(false);
        setFormError(null);
        void refreshDrafts();
      } catch (e) {
        setFormError(`撤回来失败：${String(e)}`);
      }
    },
    [refreshDrafts],
  );

  const confirmResend = useCallback(
    async (entryId: string) => {
      const sentRevision = editRevisionRef.current;
      setPendingConfirm(null);
      setSending(true);
      setFormError(null);
      try {
        const result = await invoke<SendResult>("resend_uncertain", { entryId });
        const next = describeSendResult(result);
        if (next.kind === "sent") {
          const remaining = pendingUncertain.filter((one) => one !== entryId);
          setPendingUncertain(remaining);
          draftIdRef.current = null;
          setActiveDraftId(null);
          setSavedAt(null);
          void refreshDrafts();
          if (editRevisionRef.current !== sentRevision || remaining.length > 0) {
            setSent(false);
            setOutcome(null);
            onSent?.(
              editRevisionRef.current !== sentRevision
                ? "原邮件已发送；发送期间补充的内容已保留为新草稿"
                : "已发送",
              { keepOpen: true },
            );
          } else {
            setSent(true);
            setOutcome(null);
            if (onSent) {
              onSent("已发送");
            } else {
              onClose();
            }
          }
        } else if (next.kind === "uncertain") {
          setOutcome(next);
          setPendingUncertain((prev) => (prev.includes(entryId) ? prev : [...prev, entryId]));
        } else {
          setOutcome(next);
          setPendingUncertain((prev) => prev.filter((one) => one !== entryId));
        }
      } catch (e) {
        setOutcome({
          kind: "failed",
          text: "再发一次失败",
          detail: String(e),
          messageId: null,
          entryId,
        });
      } finally {
        setSending(false);
      }
    },
    [pendingUncertain, refreshDrafts, onSent, onClose],
  );

  const handleConfirmYes = useCallback(async () => {
    const pending = pendingConfirm;
    if (pending?.kind === "resend") {
      const entryId = pending.entryId ?? outcome?.entryId ?? null;
      if (entryId === null) {
        setPendingConfirm(null);
        setFormError("拿不到这封信的编号，没法再发一次");
        return;
      }
      await confirmResend(entryId);
      return;
    }
    if (pending?.kind === "withdraw") {
      const entryId = pending.entryId ?? outcome?.entryId ?? null;
      if (entryId === null) {
        setPendingConfirm(null);
        setFormError("拿不到这封信的编号，没法撤回来");
        return;
      }
      await confirmWithdraw(entryId);
    }
  }, [pendingConfirm, outcome, confirmResend, confirmWithdraw]);

  const dirty = !isEmptyForm(form) && !sent;

  useEffect(() => {
    onDirtyChange?.(dirty);
    return () => {
      onDirtyChange?.(false);
    };
  }, [dirty, onDirtyChange]);

  useEffect(() => {
    if (!registerSaveHandler) return;
    registerSaveHandler(async () => {
      if (isEmptyForm(form)) return draftIdRef.current;
      return persistDraft(form);
    });
    return () => {
      registerSaveHandler(null);
    };
  }, [registerSaveHandler, form, persistDraft]);

  const handleClose = useCallback(() => {
    if (scheduleMenuOpen) {
      setScheduleMenuOpen(false);
      return;
    }
    if (dirty) {
      setDiscardError(null);
      setCloseConfirmOpen(true);
      return;
    }
    onClose();
  }, [dirty, onClose, scheduleMenuOpen]);

  useEffect(() => {
    if (closeRequestSeq > prevCloseSeqRef.current) {
      prevCloseSeqRef.current = closeRequestSeq;
      if (!closeConfirmOpen && missingAttKeyword === null) {
        handleClose();
      }
    }
  }, [closeRequestSeq, closeConfirmOpen, missingAttKeyword, handleClose]);

  const handleSaveAndClose = useCallback(() => {
    if (autosaveTimerRef.current !== null) {
      window.clearTimeout(autosaveTimerRef.current);
      autosaveTimerRef.current = null;
    }
    void persistDraft(form);
    onClose();
  }, [form, persistDraft, onClose]);

  const handleDiscardDraft = useCallback(async () => {
    if (discarding) return;
    setDiscarding(true);
    setDiscardError(null);
    cancelDelayedSend();
    if (autosaveTimerRef.current !== null) {
      window.clearTimeout(autosaveTimerRef.current);
      autosaveTimerRef.current = null;
    }
    discardedRef.current = true;

    let targetId = draftIdRef.current;
    if (inFlightSaveRef.current) {
      const savedId = await inFlightSaveRef.current;
      if (savedId) {
        targetId = savedId;
      }
    }

    if (targetId) {
      try {
        await invoke<boolean>("delete_draft", { id: targetId });
      } catch (e) {
        discardedRef.current = false;
        setDiscarding(false);
        setDiscardError(`丢弃草稿失败：${String(e)}。当前编辑内容已保留，请重试。`);
        return;
      }
    }

    draftIdRef.current = null;
    setActiveDraftId(null);
    setSavedAt(null);
    setDiscardError(null);
    setDiscarding(false);
    setCloseConfirmOpen(false);
    void refreshDrafts();
    onDraftsChanged?.();
    onClose();
  }, [discarding, cancelDelayedSend, refreshDrafts, onDraftsChanged, onClose]);

  const captureActiveSelection = (): {
    focusField: ComposeFocusField | null;
    selectionStart: number | null;
    selectionEnd: number | null;
  } => {
    const active = typeof document !== "undefined" ? document.activeElement : null;
    const candidates: Array<[ComposeFocusField, HTMLInputElement | HTMLTextAreaElement | null]> = [
      ["to", toInputRef.current],
      ["cc", ccInputRef.current],
      ["bcc", bccInputRef.current],
      ["subject", subjectInputRef.current],
      ["body", bodyTextareaRef.current],
    ];
    for (const [field, el] of candidates) {
      if (el && active === el) {
        return {
          focusField: field,
          selectionStart: el.selectionStart ?? null,
          selectionEnd: el.selectionEnd ?? null,
        };
      }
    }
    return { focusField: null, selectionStart: null, selectionEnd: null };
  };

  const handleScheduleSend = useCallback(() => {
    setScheduleMenuOpen(false);
    const draft = buildDraft(
      accountId,
      form,
      mode,
      draftIdRef.current,
      selectedFromAlias || null,
    );
    if (draft.to.length + draft.cc.length + draft.bcc.length === 0) {
      setFormError("定时发送前至少要填写一个收件人");
      return;
    }
    const targetAt = computeSnoozeTimestamp("tomorrow");
    addScheduledSend({
      accountId,
      accountEmail,
      to: draft.to,
      cc: draft.cc,
      bcc: draft.bcc,
      subject: draft.subject,
      bodyText: draft.bodyText,
      bodyHtml: draft.bodyHtml,
      scheduledAt: targetAt,
    });
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "本地时区";
    setOutcome({
      kind: "sent",
      text: `已加入定时发送计划（${new Date(targetAt).toLocaleString()} · ${tz}）`,
      detail: `本机保持开启并联网时投递；错过时间不会自动批量发送。${describeSendProtection("delayed_cancel").detail}`,
      messageId: null,
      entryId: null,
    });
  }, [accountId, accountEmail, form, mode, selectedFromAlias]);

  const sendBlocked = sending || sent || pendingDelayLeft !== null || outcome?.kind === "uncertain";
  const toWarnings = addressWarnings(form.to);
  const ccWarnings = addressWarnings(form.cc);
  const bccWarnings = addressWarnings(form.bcc);
  const otherUncertain = pendingUncertain.filter(
    (entryId) => entryId !== outcome?.entryId || outcome.kind !== "uncertain",
  );

  const isFloating = !docked && !standalone;
  const useCustomPos = isFloating && !minimized && !expanded && dragPos !== null;
  const useCentered = isFloating && !minimized && !expanded && dragPos === null && macDesktop;

  const panelClass = [
    "compose-panel",
    docked ? "compose-panel-docked" : "",
    standalone ? "compose-panel-standalone" : "",
    minimized ? "compose-panel-minimized" : "",
    !minimized && expanded ? "compose-panel-expanded" : "",
    useCentered ? "compose-panel-centered" : "",
    useCustomPos ? "compose-panel-positioned" : "",
  ]
    .filter(Boolean)
    .join(" ");

  const panelStyle = useCustomPos
    ? { left: `${dragPos.left}px`, top: `${dragPos.top}px` }
    : undefined;

  const hideStandaloneMacControls = macDesktop && standalone;

  const windowControls = macDesktop ? (
    <>
      <button
        type="button"
        className="compose-mac-dot compose-mac-close"
        aria-label="关闭"
        title="关闭（Esc）"
        onClick={handleClose}
      >
        <X size={8} weight="bold" aria-hidden="true" />
      </button>
      <button
        type="button"
        className="compose-mac-dot compose-mac-min compose-hide-mobile"
        aria-label={minimized ? "展开写信窗口" : "最小化"}
        title={minimized ? "展开" : "最小化"}
        onClick={() => {
          setMinimized((prev) => !prev);
          if (minimized) setExpanded(false);
        }}
      >
        <Minus size={8} weight="bold" aria-hidden="true" />
      </button>
      {!minimized && (
        <button
          type="button"
          className="compose-mac-dot compose-mac-max compose-hide-mobile"
          aria-label={expanded ? "还原写信窗口" : "放大"}
          title={expanded ? "还原" : "放大"}
          onClick={() => setExpanded((prev) => !prev)}
        >
          {expanded ? (
            <Minimize2 size={7} weight="bold" aria-hidden="true" />
          ) : (
            <Maximize2 size={7} weight="bold" aria-hidden="true" />
          )}
        </button>
      )}
    </>
  ) : (
    <>
      <button
        type="button"
        className="compose-head-btn compose-hide-mobile"
        aria-label={minimized ? "展开写信窗口" : "最小化"}
        title={minimized ? "展开" : "最小化"}
        onClick={() => {
          setMinimized((prev) => !prev);
          if (minimized) setExpanded(false);
        }}
      >
        <Minus size={15} strokeWidth={2} aria-hidden="true" />
      </button>
      {!minimized && (
        <button
          type="button"
          className="compose-head-btn compose-hide-mobile"
          aria-label={expanded ? "还原写信窗口" : "放大"}
          title={expanded ? "还原" : "放大"}
          onClick={() => setExpanded((prev) => !prev)}
        >
          {expanded ? (
            <Minimize2 size={14} strokeWidth={2} aria-hidden="true" />
          ) : (
            <Maximize2 size={14} strokeWidth={2} aria-hidden="true" />
          )}
        </button>
      )}
      <button
        type="button"
        className="compose-head-btn"
        aria-label="关闭"
        title="关闭（Esc）"
        onClick={handleClose}
      >
        <X size={15} strokeWidth={2} aria-hidden="true" />
      </button>
    </>
  );

  return (
    <>
      <section
        ref={panelRef}
        className={panelClass}
        style={panelStyle}
        data-compose-mode={standalone ? "standalone" : docked ? "docked" : "floating"}
        data-compose-position={useCustomPos ? "custom" : useCentered ? "centered" : docked ? "docked" : standalone ? "standalone" : "corner"}
        aria-label="写信面板"
      >
        {/* ---- 固定标题栏（macOS 独立窗口使用原生交通灯不重复绘制；macOS 应用内左上角红黄绿圆点；其余平台右上角） ---- */}
        <div
          className={[
            "compose-head",
            macDesktop ? "compose-head-mac" : "",
            isFloating && !minimized && !expanded ? "compose-head-draggable" : "",
            draggingPanel ? "compose-head-dragging" : "",
          ]
            .filter(Boolean)
            .join(" ")}
          data-testid="compose-head"
          onPointerDown={handleHeadPointerDown}
        >
          {macDesktop && !hideStandaloneMacControls && (
            <div className="compose-mac-controls" data-testid="compose-mac-controls">
              {windowControls}
            </div>
          )}
          <h2 className="compose-title">
            {form.subject.trim() || "新邮件"}
          </h2>
          <div className="compose-head-actions">
            {!minimized && !standalone && (
              <button
                type="button"
                className="compose-drafts-toggle compose-hide-mobile"
                data-testid="compose-popout-btn"
                title="在独立窗口中继续编辑"
                onClick={async () => {
                  let did = draftIdRef.current;
                  if (!isEmptyForm(form)) {
                    const savedId = await persistDraft(form);
                    if (savedId) did = savedId;
                  }
                  const qs = new URLSearchParams({
                    window: "compose",
                    accountId,
                    ...(did ? { draftId: did } : {}),
                    ...(selectedFromAlias ? { fromAlias: selectedFromAlias } : {}),
                  }).toString();
                  await invoke("open_detached_window", {
                    label: `compose-${did || accountId}`,
                    title: form.subject.trim() ? `写信 · ${form.subject.trim()}` : "写信 · Smail",
                    urlPath: `index.html?${qs}`,
                    width: 820,
                    height: 660,
                  }).catch(() => undefined);
                  onClose();
                }}
              >
                <ExternalLink size={12} aria-hidden="true" />
                独立窗口
              </button>
            )}
            {standalone && onRedock && (
              <button
                type="button"
                className="compose-drafts-toggle"
                data-testid="compose-redock-btn"
                title="放回主窗口右栏继续编辑"
                onClick={async () => {
                  const sel = captureActiveSelection();
                  let did = draftIdRef.current;
                  if (!isEmptyForm(form)) {
                    const savedId = await persistDraft(form);
                    if (savedId) did = savedId;
                  }
                  const payload: RedockComposePayload = {
                    accountId,
                    draftId: did,
                    fromAlias: selectedFromAlias || null,
                    mode,
                    form: {
                      ...form,
                      attachments: form.attachments.map((one) => ({ ...one })),
                    },
                    ...sel,
                  };
                  try {
                    const accepted = await onRedock(payload);
                    if (accepted === false) {
                      setFormError("未能放回主窗口右栏，当前独立窗口已保留。");
                    }
                  } catch (e) {
                    setFormError(`放回右栏失败：${String(e)}。当前独立窗口已保留。`);
                  }
                }}
              >
                放回右栏
              </button>
            )}
            {!minimized && (
              <button
                type="button"
                className="compose-drafts-toggle"
                aria-expanded={draftsOpen}
                onClick={() => setDraftsOpen((prev) => !prev)}
              >
                草稿
                {drafts.length > 0 && (
                  <span className="compose-drafts-badge">{drafts.length}</span>
                )}
              </button>
            )}
            {!macDesktop && windowControls}
          </div>
        </div>

        {!minimized && (
          <>
            {/* ---- 草稿抽屉（默认收起） ---- */}
            {draftsOpen && (
              <section className="compose-drafts" aria-label="草稿箱">
                <div className="compose-drafts-head">
                  <h3 className="compose-drafts-title">草稿箱</h3>
                  <button
                    type="button"
                    className="compose-drafts-new"
                    aria-label="新建一封"
                    onClick={startNewDraft}
                  >
                    新建一封
                  </button>
                </div>

                {draftsLoading && <p className="compose-hint">正在加载草稿…</p>}
                {!draftsLoading && drafts.length === 0 && (
                  <p className="compose-hint" data-testid="compose-drafts-empty">
                    还没有草稿。写点什么，它会自动存下来。
                  </p>
                )}
                {drafts.length > 0 && (
                  <ul className="compose-draft-list">
                    {drafts.map((draft) => (
                      <li key={draft.id}>
                        <button
                          type="button"
                          className="compose-draft-open"
                          aria-label={`打开草稿 ${draft.subject || "无主题"}`}
                          aria-current={draft.id === activeDraftId}
                          onClick={() => void openDraft(draft.id)}
                        >
                          <span className="compose-draft-subject">
                            {draft.subject.trim() === "" ? "（无主题）" : draft.subject}
                          </span>
                          <span className="compose-draft-to">
                            {draft.to.length === 0 ? "（没有收件人）" : draft.to.join("、")}
                          </span>
                          <span className="compose-draft-time">
                            {formatDateTime(draft.updatedAt)}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            )}

            {/* ---- 可滚动主体（根治底部与附件裁切） ---- */}
            <div className="compose-scroll">
              <div className="compose-header-rows">
                <div className="compose-row">
                  <span className="compose-row-label">发件人</span>
                  {aliases.length > 0 || selectedFromAlias ? (
                    <select
                      className="settings-select"
                      aria-label="发件身份"
                      data-testid="compose-from-select"
                      value={selectedFromAlias}
                      onChange={(e) => {
                        const val = e.target.value;
                        setSelectedFromAlias(val);
                        setIdentityBlocked(false);
                        setIdentityWarning(null);
                      }}
                    >
                      <option value="">{accountEmail}（主邮箱）</option>
                      {aliases
                        .filter((a) => a.status === "send_receive")
                        .map((a) => (
                          <option key={a.id} value={a.email}>
                            {a.displayName ? `${a.displayName} <${a.email}>` : a.email}（替身）
                          </option>
                        ))}
                    </select>
                  ) : (
                    <span className="compose-row-static">{accountEmail}</span>
                  )}
                </div>
                {identityWarning && (
                  <p
                    className="compose-field-warning"
                    role="alert"
                    data-testid="compose-identity-warning"
                  >
                    {identityWarning}
                  </p>
                )}

                <div className="compose-row">
                  <label className="compose-row-label" htmlFor="compose-to">
                    收件人
                  </label>
                  <input
                    ref={toInputRef}
                    id="compose-to"
                    type="text"
                    list={contacts.length > 0 ? "compose-contacts-list" : undefined}
                    value={form.to}
                    onChange={(e) => update("to", e.target.value)}
                    placeholder="多个地址用逗号分开"
                  />
                  {contacts.length > 0 && (
                    <datalist id="compose-contacts-list">
                      {contacts.map((c) => (
                        <option key={c.id} value={c.email}>
                          {c.name} ({c.group})
                        </option>
                      ))}
                    </datalist>
                  )}
                  <div className="compose-cc-toggles">
                    <button
                      type="button"
                      className="compose-bcc-toggle"
                      aria-expanded={showCc}
                      aria-label={showCc ? "隐藏抄送" : "显示抄送"}
                      onClick={() => setShowCc((prev) => !prev)}
                    >
                      抄送
                    </button>
                    <button
                      type="button"
                      className="compose-bcc-toggle"
                      aria-expanded={showBcc}
                      aria-label={showBcc ? "隐藏密送" : "显示密送"}
                      onClick={() => setShowBcc((prev) => !prev)}
                    >
                      密送
                    </button>
                  </div>
                </div>
                {toWarnings.length > 0 && (
                  <p className="compose-field-warning" role="status" data-testid="compose-address-warning">
                    {toWarnings.join("；")}
                  </p>
                )}

                {showCc && (
                  <>
                    <div className="compose-row">
                      <label className="compose-row-label" htmlFor="compose-cc">
                        抄送
                      </label>
                      <input
                        ref={ccInputRef}
                        id="compose-cc"
                        type="text"
                        list={contacts.length > 0 ? "compose-contacts-list" : undefined}
                        value={form.cc}
                        onChange={(e) => update("cc", e.target.value)}
                        placeholder="多个地址用逗号分开"
                      />
                    </div>
                    {ccWarnings.length > 0 && (
                      <p className="compose-field-warning" role="status" data-testid="compose-address-warning">
                        {ccWarnings.join("；")}
                      </p>
                    )}
                  </>
                )}

                {showBcc && (
                  <>
                    <div className="compose-row">
                      <label className="compose-row-label" htmlFor="compose-bcc">
                        密送
                      </label>
                      <input
                        ref={bccInputRef}
                        id="compose-bcc"
                        type="text"
                        list={contacts.length > 0 ? "compose-contacts-list" : undefined}
                        value={form.bcc}
                        onChange={(e) => update("bcc", e.target.value)}
                        placeholder="多个地址用逗号分开"
                      />
                    </div>
                    <p className="compose-hint" data-testid="compose-bcc-hint">
                      其他收件人看不到密送地址。
                    </p>
                    {bccWarnings.length > 0 && (
                      <p className="compose-field-warning" role="status" data-testid="compose-address-warning">
                        {bccWarnings.join("；")}
                      </p>
                    )}
                  </>
                )}

                <div className="compose-row">
                  <label className="compose-row-label" htmlFor="compose-subject">
                    主题
                  </label>
                  <input
                    ref={subjectInputRef}
                    id="compose-subject"
                    type="text"
                    value={form.subject}
                    onChange={(e) => update("subject", e.target.value)}
                    placeholder="添加主题"
                  />
                </div>
              </div>

              <div className="compose-editor-wrap">
                {mode === "plain" ? (
                  <textarea
                    ref={bodyTextareaRef}
                    className="compose-body"
                    aria-label="正文"
                    rows={8}
                    value={form.bodyText}
                    onChange={(e) => handlePlainChange(e.target.value)}
                    placeholder="写下邮件内容…"
                  />
                ) : (
                  <RichTextEditor value={form.bodyHtml} onChange={handleRichChange} />
                )}
              </div>

              {form.attachments.length > 0 && (
                <ul className="compose-attachments">
                  {form.attachments.map((attachment, index) => (
                    <li
                      key={`${attachment.path}-${attachment.name}-${index}`}
                      className="compose-attachment"
                    >
                      <span className="compose-attachment-name">{attachment.name}</span>
                      <span className="compose-attachment-size" data-testid="compose-attachment-size">
                        {attachment.size > 0
                          ? ATTACHMENT_LIMITS.formatBytes(attachment.size)
                          : "大小待后端校验"}
                      </span>
                      <button
                        type="button"
                        className="compose-attachment-remove"
                        aria-label={`移除附件 ${attachment.name}`}
                        onClick={() => removeAttachment(index)}
                      >
                        移除
                      </button>
                    </li>
                  ))}
                </ul>
              )}

              {form.attachments.length > 0 && (
                <p className="compose-hint" data-testid="compose-attachment-hint">
                  {attachmentHintText()}
                </p>
              )}

              {pendingDelayLeft !== null && (
                <div className="compose-delay-bar" role="status" data-testid="compose-delay-bar">
                  <span>等待发送（{formatSendDelayCountdown(pendingDelayLeft)}）· 尚未提交服务器</span>
                  <div className="compose-delay-actions">
                    <button
                      type="button"
                      className="compose-uncertain-button"
                      data-testid="cancel-delayed-send"
                      onClick={cancelDelayedSend}
                    >
                      取消发送
                    </button>
                    <button
                      type="button"
                      className="compose-uncertain-button"
                      onClick={() => void executeSend()}
                    >
                      立即发送
                    </button>
                  </div>
                </div>
              )}

              {outcome && (
                <div
                  className={`compose-result compose-result-${outcome.kind}`}
                  role="status"
                  data-testid="compose-send-result"
                >
                  <strong>{outcome.text}</strong>
                  {outcome.detail && (
                    <span className="compose-result-detail">{outcome.detail}</span>
                  )}
                  {outcome.kind === "sent" && outcome.messageId && (
                    <span className="compose-result-detail">Message-ID：{outcome.messageId}</span>
                  )}
                  {outcome.kind === "uncertain" && (
                    <>
                      <span className="compose-result-detail">
                        发送按钮已停用：要再发得走下面的「再发一次」或「撤回来改」，两者都会先请你确认。
                      </span>
                      <div className="compose-uncertain-actions">
                        <button
                          type="button"
                          className="compose-uncertain-button"
                          aria-label="再发一次"
                          onClick={() => {
                            if (!outcome.entryId) {
                              setFormError("拿不到这封信的编号，没法再发一次");
                              return;
                            }
                            setPendingConfirm(resendConfirm(outcome.entryId));
                          }}
                        >
                          再发一次
                        </button>
                        <button
                          type="button"
                          className="compose-uncertain-button"
                          aria-label="撤回来改"
                          onClick={() => {
                            if (!outcome.entryId) {
                              setFormError("拿不到这封信的编号，没法撤回来");
                              return;
                            }
                            setPendingConfirm(withdrawConfirm(outcome.entryId));
                          }}
                        >
                          撤回来改
                        </button>
                      </div>
                    </>
                  )}
                  {outcome.kind === "failed" && (
                    <span className="compose-result-detail">改完可以直接再点「发送」重试。</span>
                  )}
                </div>
              )}

              {otherUncertain.length > 0 && (
                <div className="compose-uncertain-pending" data-testid="compose-uncertain-pending">
                  <strong>另外还有 {otherUncertain.length} 封结果未确认的信</strong>
                  <span className="compose-result-detail">
                    服务器没确认这些信有没有送到。每一封都可以单独撤回来改——撤回来不会重发，但对方如果已经收到了，改完再发就会变成两封。
                  </span>
                  <ul className="compose-uncertain-list">
                    {otherUncertain.map((entryId) => (
                      <li key={entryId} className="compose-uncertain-item">
                        <span>…{entryId.slice(-6)}</span>
                        <button
                          type="button"
                          className="compose-uncertain-button"
                          aria-label={`撤回来改 ${entryId}`}
                          onClick={() => setPendingConfirm(withdrawConfirm(entryId))}
                        >
                          撤回来改
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {pendingConfirm && (
                <div
                  className="compose-confirm"
                  role="alertdialog"
                  aria-modal="true"
                  aria-labelledby="compose-confirm-title"
                  data-testid="compose-confirm"
                >
                  <h3 id="compose-confirm-title">{pendingConfirm.title}</h3>
                  <p className="compose-confirm-text">{pendingConfirm.text}</p>
                  <div className="compose-confirm-actions">
                    <button
                      type="button"
                      className="compose-confirm-yes"
                      aria-label={pendingConfirm.confirmLabel}
                      onClick={() => void handleConfirmYes()}
                    >
                      {pendingConfirm.confirmLabel}
                    </button>
                    <button
                      type="button"
                      className="compose-confirm-no"
                      aria-label="取消"
                      onClick={() => setPendingConfirm(null)}
                    >
                      取消
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* ---- 固定底部动作条（#95 防逐字换行 + split-button 定时发送 + 窄宽自动收敛） ---- */}
            <div
              ref={actionsRef}
              className={
                compactToolbar
                  ? "compose-actions compose-actions-compact"
                  : "compose-actions"
              }
              data-testid="compose-actions"
              data-compact={compactToolbar ? "true" : "false"}
            >
              <div
                ref={scheduleWrapRef}
                className="compose-send-split"
                role="group"
                aria-label="发送操作"
              >
                <button
                  type="button"
                  className="compose-send"
                  disabled={sendBlocked}
                  onClick={() => void handleSend()}
                >
                  <Send size={14} strokeWidth={2} aria-hidden="true" />
                  <span>{sending ? "发送中…" : "发送"}</span>
                </button>
                <button
                  type="button"
                  className="compose-send-caret"
                  data-testid="compose-schedule-trigger"
                  aria-label="定时发送选项"
                  aria-haspopup="menu"
                  aria-expanded={scheduleMenuOpen}
                  title="更多发送选项（定时发送）"
                  disabled={sendBlocked}
                  onClick={() => setScheduleMenuOpen((prev) => !prev)}
                >
                  <ChevronDown size={13} strokeWidth={2.2} aria-hidden="true" />
                </button>
                {scheduleMenuOpen && (
                  <div
                    className="compose-schedule-menu"
                    role="menu"
                    data-testid="compose-schedule-menu"
                  >
                    <button
                      type="button"
                      role="menuitem"
                      className="compose-schedule-item"
                      data-testid="compose-schedule-btn"
                      disabled={sendBlocked}
                      title="定时发送（默认安排至明早 09:00 本机投递，重启保留）"
                      onClick={handleScheduleSend}
                    >
                      <Clock size={14} aria-hidden="true" />
                      <span>定时发送（明早 09:00）</span>
                    </button>
                  </div>
                )}
              </div>

              <div className="compose-toolbar-tools">
                <div className="compose-mode" role="group" aria-label="正文编辑模式">
                  <button
                    type="button"
                    className="compose-mode-button"
                    aria-label="纯文本模式"
                    title="纯文本模式"
                    aria-pressed={mode === "plain"}
                    onClick={() => switchMode("plain")}
                  >
                    {compactToolbar ? "纯" : "纯文本"}
                  </button>
                  <button
                    type="button"
                    className="compose-mode-button"
                    aria-label="富文本模式"
                    title="富文本模式"
                    aria-pressed={mode === "rich"}
                    onClick={() => switchMode("rich")}
                  >
                    {compactToolbar ? "富" : "富文本"}
                  </button>
                </div>

                <button
                  type="button"
                  className={
                    mode === "rich"
                      ? "compose-attach-button compose-format-active"
                      : "compose-attach-button"
                  }
                  aria-label="格式 Aa"
                  aria-pressed={mode === "rich"}
                  title={mode === "rich" ? "切换回纯文本" : "切换到富文本并展开格式工具栏"}
                  onClick={() => switchMode(mode === "rich" ? "plain" : "rich")}
                >
                  <Type size={15} strokeWidth={1.9} aria-hidden="true" />
                  <span className="compose-tool-label">格式 Aa</span>
                </button>

                <button
                  type="button"
                  className="compose-attach-button"
                  aria-label="添加附件"
                  title={attachmentHintText()}
                  onClick={() => void handlePickFiles()}
                >
                  <Paperclip size={15} strokeWidth={1.9} aria-hidden="true" />
                  <span className="compose-tool-label">附件</span>
                </button>
              </div>

              <span
                className="compose-saved"
                data-testid="compose-saved"
                title={
                  savedAt !== null
                    ? `草稿已保存 ${savedAt}`
                    : savingDraft
                      ? "正在保存草稿…"
                      : "改动后会自动存草稿"
                }
              >
                {savedAt !== null
                  ? compactToolbar
                    ? "已保存"
                    : `草稿已保存 ${savedAt}`
                  : savingDraft
                    ? compactToolbar
                      ? "保存中…"
                      : "正在保存草稿…"
                    : compactToolbar
                      ? ""
                      : "改动后会自动存草稿"}
              </span>
            </div>
          </>
        )}
      </section>

      <ConfirmDialog
        open={missingAttKeyword !== null}
        onOpenChange={(open) => {
          if (!open) setMissingAttKeyword(null);
        }}
        title="可能忘记添加附件"
        description={`内容里提到了「${missingAttKeyword ?? "附件"}」，但还没有添加任何文件。确定要直接发送吗？`}
        confirmLabel="仍然发送"
        cancelLabel="返回添加附件"
        testId="compose-missing-attachment-confirm"
        onConfirm={() => {
          setMissingAttKeyword(null);
          handleSend({ skipAttachmentCheck: true });
        }}
      />

      <ConfirmDialog
        open={closeConfirmOpen}
        onOpenChange={(open) => {
          if (discarding) return;
          setCloseConfirmOpen(open);
          if (!open) setDiscardError(null);
        }}
        title="要保留这封草稿吗？"
        description="这封邮件还没有发送。你可以将当前内容保存到草稿箱，稍后继续编辑，或者直接丢弃本次改动。"
        confirmLabel="保存草稿并关闭"
        cancelLabel="继续编辑"
        testId="compose-close-confirm"
        autoFocusCancel
        confirmDisabled={discarding}
        error={discardError}
        leftAction={{
          label: discarding ? "正在丢弃…" : "丢弃草稿",
          danger: true,
          disabled: discarding,
          testId: "compose-discard-btn",
          onClick: handleDiscardDraft,
        }}
        onConfirm={handleSaveAndClose}
      />
    </>
  );
}

export default ComposePanel;
