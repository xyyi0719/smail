/**
 * 页面里那个「假 Tauri 后端」的实现。
 *
 * **这些函数会被整个序列化成源码注入浏览器**（见 `e2e/harness.ts` 的
 * `page.addInitScript`），所以它们必须自包含：只能用参数、局部变量和
 * 浏览器全局对象，**不能**引用模块作用域里的任何东西。
 * 这也是为什么类型定义放在函数体里——`interface` 只参与编译期，序列化后不留痕。
 *
 * 为什么不在页面里 `import`：页面加载的是 `src/` 里的真实应用代码，它只认
 * `window.__TAURI_INTERNALS__`；把假后端作为一段纯脚本注入，就不用给应用
 * 加任何 `import.meta.env` 之类的测试开关（业务代码零改动）。
 */

/** 假后端里的数据。与 `src/types.ts` 的形状一致，这里只关心 E2E 用到的字段。 */
export interface TauriDaemonConfig {
  accounts: Array<Record<string, unknown>>;
  folders: Array<Record<string, unknown>>;
  messages: Array<{ uid: number; flags: number } & Record<string, unknown>>;
  body: Record<string, unknown>;
  /** 可选：按 uid 返回不同正文（供多封展示截图使用）。 */
  bodiesByUid?: Record<number, Record<string, unknown>>;
  /** 可选：按 messageId 返回附件列表。 */
  attachmentsByMessageId?: Record<string, Array<Record<string, unknown>>>;
  /** `send_message` 返回的状态；默认 `sent`。 */
  sendState?: "sent" | "uncertain" | "failed";
}

/** 注入后挂到 `window.__E2E_DAEMON__` 上的观测口（用例从这里读调用记录）。 */
export interface TauriDaemon {
  /** 按顺序记下的每次 invoke：命令名 + 参数。 */
  calls: Array<{ cmd: string; args: Record<string, unknown> }>;
  /** 当前在页面里的草稿（`save_draft` 写进来）。 */
  drafts: Array<Record<string, unknown>>;
  /** 每次 `send_message` 收到的草稿全文。 */
  sent: Array<Record<string, unknown>>;
  /** 被 `plugin:opener|open_url` 「打开」过的地址（不会真拉浏览器）。 */
  opened: string[];
}

/**
 * 装好 `window.__TAURI_INTERNALS__` 与两个插件的假 IPC。
 *
 * IPC 形状照着 Tauri v2 运行时：`@tauri-apps/api/core` 的 `invoke` 就是
 * `window.__TAURI_INTERNALS__.invoke(cmd, args, options)`；插件的命令名是
 * `plugin:<插件名>|<命令>`。按命令名分发，行为尽量贴近 Rust 侧真正的语义
 * （`save_draft` 分配 id、`set_message_flag` 改本地账本后再由 `list_messages` 读回来）。
 *
 * 必须是普通函数（`toString()` 序列化后要能独立执行）。
 */
export function installDaemon(config: TauriDaemonConfig): void {
  type Args = Record<string, unknown>;
  type Message = { uid: number; flags: number };
  type DraftInput = {
    id?: string;
    accountId: string;
    to: string[];
    cc: string[];
    bcc: string[];
    subject: string;
    bodyText: string;
    bodyHtml?: string | null;
    attachments: unknown[];
  };

  const internals = window as unknown as Record<string, unknown>;
  const sentState = config.sendState ?? "sent";
  const messages = config.messages;
  // 与 `src/types.ts` 的 FLAG_FLAGGED / FLAG_SEEN 一致。
  const FLAG_SEEN = 1 << 0;
  const FLAG_FLAGGED = 1 << 2;

  const daemon: TauriDaemon = {
    calls: [],
    drafts: [],
    sent: [],
    opened: [],
  };
  internals.__E2E_DAEMON__ = daemon;

  let draftCounter = 0;

  const commandHandlers: Record<string, (args: Args) => unknown> = {
    list_accounts: () => config.accounts,
    // DKIM 未配置时后端返回 `null`（面板显示「未配置，发出的邮件不带签名」）。
    // 缺这个桩会让面板顶部出现一条红色报错，把截图弄脏。
    get_dkim_config: () => null,
    // 附件列表：fixtures 里的邮件没有附件，返回空数组。
    // 缺这个桩会让正文上方出现一条红色「附件：…」报错。
    list_attachments: (args) => {
      const mid = String(args.messageId ?? "");
      return config.attachmentsByMessageId?.[mid] ?? [];
    },
    app_info: () => ({
      name: "Smail",
      version: "0.5.2",
      platform: "e2e",
      dataDir: null,
    }),
    list_folders: () => config.folders,
    list_unified_inbox: () => config.messages.map((one) => ({ ...one })),
    get_domain_avatar: () => null,
    get_ai_settings: () => ({
      enabled: true,
      mcpEnabled: false,
      mcpPort: 0,
      provider: "local_cli",
      cliCommand: "codex",
      apiBaseUrl: "",
      apiModel: "",
      hasApiKey: false,
      allowedAccountIds: [],
      mcpClients: [],
      usageRecords: [],
    }),
    vault_connection_status: () => ({
      connected: false,
      persisted: false,
      baseUrl: null,
      username: null,
      remoteDir: null,
    }),
    get_notification_permission_status: () => "granted",
    request_notification_permission: () => "granted",
    set_app_background: () => undefined,
    has_app_lock_passcode: () => false,
    set_app_lock_state: (args) => Boolean(args.locked),
    update_live_activity_status: () => undefined,
    list_briefing_messages: () => ({
      messages: [],
      coveredAccountIds: [],
      unsyncedAccountIds: [],
      excludedUnauthorizedCount: 0,
      totalScanned: 0,
      usingAllLocalAccounts: true,
    }),
    list_account_aliases: () => [],
    list_all_attachments: () => [],
    list_starred_messages: () =>
      config.messages
        .filter((one) => {
          const flags = "flags" in one && typeof one.flags === "number" ? one.flags : 0;
          return (flags & 4) !== 0;
        })
        .map((one) => ({ ...one })),
    // 每次都返回新的对象：按文件夹过滤（与真后端一致）。
    list_messages: (args) =>
      config.messages
        .filter((one) => {
          if (args.folderId && "folderId" in one && one.folderId !== args.folderId) {
            return false;
          }
          return true;
        })
        .map((one) => ({ ...one })),
    // 本地搜索：按查询词做大小写不敏感的子串匹配（多个词是 AND），
    // 命中词用 `**` 包住——前端靠这个高亮。真后端走 SQLite FTS5，
    // 这里只是让「搜到了 → 点开」这条路径能被测到。
    search_messages: (args) => {
      const raw = String(args.query ?? "").trim();
      if (raw === "") {
        return [];
      }
      const terms = raw.toLowerCase().split(/\s+/);
      const limit = Number(args.limit ?? 50);
      return config.messages
        .filter((one) => {
          const from = Array.isArray(one.from)
            ? (one.from as Array<{ name?: string | null; email?: string }>)
                .map((address) => `${address.name ?? ""} ${address.email ?? ""}`)
                .join(" ")
            : "";
          const haystack = `${String(one.subject ?? "")} ${String(one.snippet ?? "")} ${from}`.toLowerCase();
          return terms.every((term) => haystack.includes(term));
        })
        .slice(0, limit)
        .map((one) => {
          const from = Array.isArray(one.from)
            ? (one.from as Array<{ name?: string | null; email?: string }>)[0]
            : undefined;
          const snippet = String(one.snippet ?? "");
          const first = terms[0] ?? "";
          const at = first === "" ? -1 : snippet.toLowerCase().indexOf(first);
          const marked =
            at >= 0
              ? `${snippet.slice(0, at)}**${snippet.slice(at, at + first.length)}**${snippet.slice(at + first.length)}`
              : snippet;
          return {
            messageId: one.messageId ?? one.id,
            accountId: one.accountId,
            folderId: one.folderId,
            uid: one.uid,
            subject: String(one.subject ?? ""),
            from: from ? `${from.name ?? ""} ${from.email ?? ""}`.trim() : "",
            dateSent: one.dateSent ?? null,
            snippet: marked,
          };
        });
    },
    open_message: (args) => {
      const uid = Number(args.uid ?? 0);
      return config.bodiesByUid?.[uid] ?? config.body;
    },
    set_message_flag: (args) => {
      const uid = Number(args.uid);
      const message = messages.find((one) => one.uid === uid) as
        | Message
        | undefined;
      if (!message) {
        throw new Error(`没有 uid=${uid} 的邮件`);
      }
      const bit = args.flag === "flagged" ? FLAG_FLAGGED : FLAG_SEEN;
      message.flags =
        args.value === true ? message.flags | bit : message.flags & ~bit;
      return { queued: false, applied: true, state: "succeeded", message: null };
    },
    move_messages: (args) => {
      const uids = Array.isArray(args.uids) ? (args.uids as number[]) : [];
      const destId = String(args.destinationFolderId ?? "");
      for (const one of messages) {
        if (uids.includes(one.uid)) {
          one.folderId = destId;
        }
      }
      return {
        queued: false,
        applied: uids.length,
        retryable: 0,
        failed: 0,
        uncertain: 0,
        message: `${uids.length} 封已提交`,
      };
    },
    delete_messages: (args) => {
      const uids = Array.isArray(args.uids) ? (args.uids as number[]) : [];
      const kept = messages.filter((one) => !uids.includes(one.uid));
      messages.length = 0;
      messages.push(...kept);
      return {
        queued: false,
        applied: uids.length,
        retryable: 0,
        failed: 0,
        uncertain: 0,
        message: `${uids.length} 封已提交`,
      };
    },
    delete_account: (args) => {
      const id = String(args.id ?? "");
      const kept = config.accounts.filter((a) => a.id !== id);
      const removed = kept.length < config.accounts.length;
      config.accounts = kept;
      return removed;
    },
    sync_account: () => ({
      folders: config.folders.length,
      added: 0,
      removed: 0,
    }),
    forget_credential: () => true,
    save_credential: () => undefined,
    // WebDAV 同步：E2E 不真的连网。上传回一个固定摘要，导入回一个账户。
    vault_upload: () => ({ accountCount: config.accounts.length, ciphertextBytes: 1024 }),
    vault_import: () => ({ imported: 1, skippedExisting: [], withoutCredential: [] }),
    // 网络代理设置
    get_proxy_settings: () => ({
      mode: "off",
      scheme: "socks5",
      host: "",
      port: 7890,
      username: null,
      password: null,
      providers: ["google", "exchange"],
    }),
    save_proxy_settings: (args) => args.settings,
    test_proxy_connection: () => ({
      ok: true,
      latencyMs: 36,
      target: "imap.gmail.com:993",
      message: "代理可用：经 SOCKS5 127.0.0.1:7890 成功连通 imap.gmail.com:993（耗时 36 ms）",
    }),
    create_account: (args) => {
      const request = (args.request ?? {}) as { email?: string; provider?: string };
      // 界面拿到 id 后要存凭据并选中新账户，所以这里给一个稳定的 id。
      return { id: "acc-new", email: request.email ?? "new@example.com", provider: request.provider };
    },

    // ---------------- 写信 ----------------
    save_draft: (args) => {
      const draft = args.draft as DraftInput;
      const id = draft.id ?? `draft-${++draftCounter}`;
      const dto = {
        id,
        accountId: draft.accountId,
        subject: draft.subject,
        to: draft.to,
        state: "draft",
        updatedAt: Date.now(),
      };
      daemon.drafts = [...daemon.drafts.filter((one) => one.id !== id), dto];
      return dto;
    },
    list_drafts: (args) =>
      daemon.drafts.filter((one) => one.accountId === args.accountId),
    get_draft: (args) => {
      const found = daemon.drafts.find((one) => one.id === args.id);
      if (!found) {
        throw new Error(`没有 id=${args.id} 的草稿`);
      }
      return found;
    },
    send_message: (args) => {
      const draft = args.draft as DraftInput;
      daemon.sent.push({ ...draft, bodyHtml: draft.bodyHtml ?? null });
      return {
        messageId: `<sent-${daemon.sent.length}@example.com>`,
        entryId: `entry-${daemon.sent.length}`,
        state: sentState,
        detail: null,
      };
    },
    resend_uncertain: () => {
      throw new Error("E2E 里没有准备 resend_uncertain");
    },
    withdraw_draft: () => false,
  };

  // 页面里的 `fetch`：不拦的话 dev server 的 HMR 长连接会一直挂着，
  // 用例结束关页面时偶尔会报「连接被重置」。返回一个永远挂起的 promise。
  // （这个函数在浏览器里跑，不会被 Node 的参数类型检查拦下，所以先转成 unknown。）
  (internals as { fetch: unknown }).fetch = () => new Promise(() => undefined);

  // 插件命令（`plugin:<名字>|<命令>`）。真插件会拉起原生窗口/系统浏览器，
  // headless chromium 里没有这些，于是换成可观测的假实现。
  const pluginHandlers: Record<string, (args: Args) => unknown> = {
    // 文件选择框：默认「什么都没选」。用例需要选文件时，
    // 先 `page.evaluate` 往 `__E2E_PICKED_FILES__` 里塞路径。
    "plugin:dialog|open": () => {
      const picked = internals.__E2E_PICKED_FILES__ as string[] | undefined;
      internals.__E2E_PICKED_FILES__ = undefined;
      return picked ?? null;
    },
    // 真插件会拉起系统浏览器；这里只记账——用例据此断言
    // 「点邮件里的链接不会让应用窗口跳走」。
    "plugin:opener|open_url": (args) => {
      daemon.opened.push(String(args.url));
      return undefined;
    },
    // 事件订阅。应用在挂载时注册后端事件（`import_mail` 之类的刷新提示）。
    // 没有这个桩时页面上会出现一条红色的「操作失败」——**那不是产品缺陷，
    // 是这套假后端缺命令**（2026-11-10 做截图时才发现）。
    "plugin:event|listen": () => 0,
    "plugin:event|unlisten": () => undefined,
    // 「用文件管理器打开」。真插件会拉起文件管理器，这里只记账。
    "plugin:opener|open_path": (args) => {
      daemon.opened.push(String(args.path ?? ""));
      return undefined;
    },
    "plugin:opener|reveal_item_in_dir": (args) => {
      daemon.opened.push(String(args.path ?? ""));
      return undefined;
    },
  };

  internals.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
    unregisterListener: () => undefined,
  };
  internals.__TAURI_INTERNALS__ = {
    invoke: async (cmd: string, args: Args = {}) => {
      daemon.calls.push({ cmd, args });
      const handler = commandHandlers[cmd] ?? pluginHandlers[cmd];
      if (!handler) {
        throw new Error(`E2E 里没有为命令「${cmd}」准备桩`);
      }
      return handler(args);
    },
    // 事件订阅：应用只调用，不需要真的推送（E2E 用例不测后台事件）。
    transformCallback: (callback: unknown) => callback,
    unregisterCallback: () => undefined,
    convertFileSrc: (path: string) => path,
    metadata: {
      currentWindow: { label: "main" },
      currentWebview: { label: "main" },
    },
  };
}
