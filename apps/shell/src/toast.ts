/**
 * 全局右上角自动淡入淡出浮层气泡（Toast）单一事实源与事件总线。
 *
 * 维护约定：
 * 1. 全站（主窗口、独立写信/阅读子窗口、设置与所有弹窗）的所有临时操作提醒、成功/失败提示
 *    必须统一调用 `showToast(...)`，禁止在页面底部或弹窗内部另开临时提示横条。
 * 2. 调整气泡位置、停留时长、淡出动画时长、最大并发堆叠条数与悬停暂停策略时，
 *    只需修改下方 `TOAST_CONFIG`（`styles/toast.css` 的默认淡出时长与之保持一致，
 *    组件运行时也会把 `fadeOutMs` 写入 CSS 变量 `--toast-fade-ms` 确保单一事实源生效）。
 * 3. 若要保持表单字段下方的静态校验提示、实时模拟预览结果或包含操作按钮的持久确认卡片
 *    （如延迟发送倒计时、未确认发信后的「再发一次/撤回来改」），请保留在原处，不要塞进临时气泡。
 */

/** 气泡严重级别（`unknown` 与 `NoticeKind` 对齐，用于 IMAP/SMTP 结果未确认场景）。 */
export type ToastKind = "ok" | "info" | "warn" | "error" | "unknown";

/** 气泡内置可选操作按钮（例如「撤销」）。 */
export interface ToastAction {
  /** 按钮文案，建议 2–4 个字。 */
  label: string;
  /** 点击回调；执行后自动触发当前气泡淡出关闭。 */
  onClick: () => void;
}

/**
 * 全局气泡核心配置（单一事实源）。
 *
 * 调参建议：
 * - `defaultDurationMs`：`ok` / `info` 正常提示建议维持 3000–4500ms，既能看清也不长期遮挡右上角操作区。
 * - `errorDurationMs`：`error` / `warn` / `unknown` 涉及异常或需核对的状态建议略长（4500–6500ms）。
 * - `fadeOutMs`：与视觉过渡时长绑定，推荐 180–280ms；过短显得闪烁，过长导致连点关闭迟钝。
 * - `maxVisible`：桌面右上角建议 3–5 条，避免遮挡阅读区工具栏。
 * - `dedupeWindowMs`：连点按钮时相同级别与文案的防刷屏合并窗口（毫秒）。
 */
export const TOAST_CONFIG = {
  /** 气泡锚点位置：桌面端顶部正中（移动端在 `toast.css` 中收敛到顶栏下方）。 */
  position: "top-center" as const,
  /** `ok` / `info` 类型气泡默认停留时长（毫秒）。 */
  defaultDurationMs: 3500,
  /** 带「撤销」等操作按钮时的最短停留时长（毫秒），避免用户来不及点击。 */
  actionDurationMs: 5500,
  /** `error` / `warn` / `unknown` 类型气泡默认停留时长（毫秒）。 */
  errorDurationMs: 5000,
  /** 淡出过渡时长（毫秒）；结束后才真正从 DOM 队列移除。 */
  fadeOutMs: 220,
  /** 屏幕上同时最多展示的气泡条数，超出自动淘汰最早一条。 */
  maxVisible: 4,
  /** 鼠标悬停时是否暂停自动淡出倒计时，移开后从剩余时间继续。 */
  pauseOnHover: true,
  /** 相邻重复文案去重/刷新计时窗口（毫秒），防止连续点击刷屏。 */
  dedupeWindowMs: 1200,
} as const;

/** 调用 `showToast` 时的输入参数。 */
export interface ToastInput {
  /** 语义级别，决定图标、配色与默认停留时长。 */
  kind: ToastKind;
  /** 给用户看的提示正文。 */
  text: string;
  /** 可选自定义停留时长（毫秒）；传 `0` 或负数表示常驻直到用户手动关闭。 */
  durationMs?: number;
  /** 可选操作按钮（如「撤销」）。 */
  action?: ToastAction;
  /** 可选稳定 ID：同 ID 重复推送会原地更新并重置计时，避免同一来源堆叠多条。 */
  id?: string;
  /** 可选测试标识（`data-testid`），默认 `"app-notice"`。 */
  testId?: string;
}

/** 内部与视图渲染使用的完整气泡快照项。 */
export interface ToastItem {
  id: string;
  kind: ToastKind;
  text: string;
  action?: ToastAction;
  testId: string;
  /** 是否正在执行淡出动画；为 `true` 时等待 `fadeOutMs` 后移除。 */
  leaving: boolean;
  /** 实际停留时长（毫秒），`<= 0` 表示不自动关闭。 */
  durationMs: number;
  /** 创建/最近一次刷新时间戳（毫秒）。 */
  createdAt: number;
  /** 用于触发重新淡入动画或计时重置的递增序号。 */
  seq: number;
}

interface TimerRecord {
  dismissTimer: ReturnType<typeof globalThis.setTimeout> | null;
  removeTimer: ReturnType<typeof globalThis.setTimeout> | null;
  /** 本段倒计时开始时间戳。 */
  startedAt: number;
  /** 剩余毫秒数（悬停暂停时冻结，移开后按此值重启）。 */
  remainingMs: number;
  /** 当前是否处于悬停暂停状态。 */
  paused: boolean;
}

type Listener = () => void;

const listeners = new Set<Listener>();
const timers = new Map<string, TimerRecord>();
let items: ToastItem[] = [];
let nextIdSeq = 1;
let nextUpdateSeq = 1;

/** 按语义级别解析默认停留时长。 */
function resolveDurationMs(input: ToastInput): number {
  if (typeof input.durationMs === "number") {
    return input.durationMs;
  }
  const base =
    input.kind === "error" || input.kind === "warn" || input.kind === "unknown"
      ? TOAST_CONFIG.errorDurationMs
      : TOAST_CONFIG.defaultDurationMs;
  return input.action ? Math.max(base, TOAST_CONFIG.actionDurationMs) : base;
}

function emitChange(): void {
  for (const listener of listeners) {
    listener();
  }
}

function clearItemTimers(id: string): void {
  const rec = timers.get(id);
  if (!rec) return;
  if (rec.dismissTimer !== null) {
    globalThis.clearTimeout(rec.dismissTimer);
    rec.dismissTimer = null;
  }
  if (rec.removeTimer !== null) {
    globalThis.clearTimeout(rec.removeTimer);
    rec.removeTimer = null;
  }
  timers.delete(id);
}

function scheduleAutoDismiss(id: string, durationMs: number): void {
  clearItemTimers(id);
  if (durationMs <= 0) return;

  const rec: TimerRecord = {
    dismissTimer: null,
    removeTimer: null,
    startedAt: Date.now(),
    remainingMs: durationMs,
    paused: false,
  };
  rec.dismissTimer = globalThis.setTimeout(() => {
    dismissToast(id);
  }, durationMs);
  timers.set(id, rec);
}

function finalizeRemove(id: string): void {
  clearItemTimers(id);
  const next = items.filter((item) => item.id !== id);
  if (next.length !== items.length) {
    items = next;
    emitChange();
  }
}

/**
 * 推送一条全局右上角淡入淡出气泡。
 *
 * 返回最终生效的气泡 ID，供调用方按需提前 `dismissToast(id)`。
 */
export function showToast(input: ToastInput): string {
  const text = input.text.trim();
  if (!text) return input.id ?? "";

  const now = Date.now();
  const durationMs = resolveDurationMs(input);
  const testId = input.testId ?? "app-notice";
  const seq = nextUpdateSeq++;

  // 1. 显式指定 ID 时：若队列里已存在，原地替换文案/动作并重置倒计时。
  if (input.id) {
    const existing = items.find((item) => item.id === input.id);
    if (existing) {
      items = items.map((item) =>
        item.id === input.id
          ? {
              ...item,
              kind: input.kind,
              text,
              action: input.action,
              testId,
              leaving: false,
              durationMs,
              createdAt: now,
              seq,
            }
          : item,
      );
      scheduleAutoDismiss(existing.id, durationMs);
      emitChange();
      return existing.id;
    }
  }

  // 2. 相邻重复文案短窗口去重：刷新计时并取消正在进行的淡出，避免连点刷屏。
  const duplicate = items.find(
    (item) =>
      item.kind === input.kind &&
      item.text === text &&
      now - item.createdAt <= TOAST_CONFIG.dedupeWindowMs,
  );
  if (duplicate) {
    items = items.map((item) =>
      item.id === duplicate.id
        ? {
            ...item,
            action: input.action ?? item.action,
            testId: input.testId ?? item.testId,
            leaving: false,
            durationMs,
            createdAt: now,
            seq,
          }
        : item,
    );
    scheduleAutoDismiss(duplicate.id, durationMs);
    emitChange();
    return duplicate.id;
  }

  // 3. 新增气泡入队。
  const id = input.id ?? `toast-${nextIdSeq++}`;
  const nextItem: ToastItem = {
    id,
    kind: input.kind,
    text,
    action: input.action,
    testId,
    leaving: false,
    durationMs,
    createdAt: now,
    seq,
  };
  items = [...items, nextItem];

  // 4. 超出最大并发条数时淘汰最早一条（直接移除最旧记录并清理定时器）。
  while (items.length > TOAST_CONFIG.maxVisible) {
    const oldest = items[0];
    if (!oldest) break;
    clearItemTimers(oldest.id);
    items = items.slice(1);
  }

  scheduleAutoDismiss(id, durationMs);
  emitChange();
  return id;
}

/**
 * 触发指定气泡平滑淡出，并在 `TOAST_CONFIG.fadeOutMs` 后移出队列。
 * 重复调用或 ID 不存在时安全空操作。
 */
export function dismissToast(id: string): void {
  const target = items.find((item) => item.id === id);
  if (!target || target.leaving) return;

  clearItemTimers(id);
  items = items.map((item) => (item.id === id ? { ...item, leaving: true } : item));
  emitChange();

  const rec: TimerRecord = {
    dismissTimer: null,
    removeTimer: globalThis.setTimeout(() => {
      finalizeRemove(id);
    }, TOAST_CONFIG.fadeOutMs),
    startedAt: Date.now(),
    remainingMs: 0,
    paused: false,
  };
  timers.set(id, rec);
}

/** 鼠标悬停时暂停自动淡出，记录剩余毫秒数。 */
export function pauseToast(id: string): void {
  if (!TOAST_CONFIG.pauseOnHover) return;
  const target = items.find((item) => item.id === id);
  if (!target || target.leaving) return;
  const rec = timers.get(id);
  if (!rec || rec.paused || rec.dismissTimer === null) return;

  const elapsed = Date.now() - rec.startedAt;
  rec.remainingMs = Math.max(0, rec.remainingMs - elapsed);
  globalThis.clearTimeout(rec.dismissTimer);
  rec.dismissTimer = null;
  rec.paused = true;
}

/** 鼠标移开后按剩余毫秒数恢复自动淡出。 */
export function resumeToast(id: string): void {
  if (!TOAST_CONFIG.pauseOnHover) return;
  const target = items.find((item) => item.id === id);
  if (!target || target.leaving) return;
  const rec = timers.get(id);
  if (!rec || !rec.paused) return;

  rec.paused = false;
  rec.startedAt = Date.now();
  const wait = Math.max(300, rec.remainingMs);
  rec.dismissTimer = globalThis.setTimeout(() => {
    dismissToast(id);
  }, wait);
}

/** 立即清空全部气泡与挂起定时器（用于窗口销毁或测试隔离）。 */
export function clearAllToasts(): void {
  for (const id of Array.from(timers.keys())) {
    clearItemTimers(id);
  }
  if (items.length > 0) {
    items = [];
    emitChange();
  }
}

/** 订阅全局气泡列表变更。 */
export function subscribeToasts(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** 获取当前气泡列表不可变快照（供 `useSyncExternalStore` 使用）。 */
export function getToastsSnapshot(): ToastItem[] {
  return items;
}
