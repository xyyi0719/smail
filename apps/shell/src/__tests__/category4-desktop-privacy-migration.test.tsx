import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import SettingsModal from "../components/SettingsModal";
import StoragePanel from "../components/StoragePanel";
import ToastViewport from "../components/ToastViewport";
import AppLockOverlay from "../components/AppLockOverlay";
import AccountAliasesSection from "../components/AccountAliasesSection";
import ComposePanel from "../components/ComposePanel";
import {
  DEFAULT_DESKTOP_PREFS,
  resolveReplyIdentity,
  resolveStartupTarget,
  saveAliasesForAccount,
} from "../preferences";
import { makeAccount } from "../test/fixtures";

const invokeMock = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

vi.mock("@tauri-apps/plugin-opener", () => ({
  openUrl: vi.fn(),
  openPath: vi.fn(),
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: vi.fn(),
  save: vi.fn(),
}));

beforeEach(() => {
  invokeMock.mockReset();
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
});

describe("第 4 类验收：偏好设置、用量统计、邮件迁移、多窗口、应用锁、替身别名与实时活动（#20 #39 #36 #38 #37 #29 #8）", () => {
  it("#20：设置搜索支持「静音」「免打扰」直达通知并支持无结果清除；启动页在 AI 停用或账号删除时自动回退", async () => {
    invokeMock.mockResolvedValue(false);
    const acc = makeAccount({ id: "acc-1", email: "work@example.com" });

    render(
      <SettingsModal
        open
        onOpenChange={() => {}}
        initialTab="accounts"
        accounts={[acc]}
        accountId={acc.id}
        onSelectAccount={() => {}}
        onDeleteAccount={() => {}}
        onSynced={() => {}}
        onError={() => {}}
        onNotice={() => {}}
        onChanged={() => {}}
        onAddAccount={() => {}}
      />,
    );

    const searchInput = screen.getByTestId("settings-search-input");
    fireEvent.change(searchInput, { target: { value: "静音" } });
    expect(screen.getByRole("heading", { name: "通知" })).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByTestId("notification-permission-status")).not.toHaveTextContent(
        "检测中",
      );
    });

    fireEvent.change(searchInput, { target: { value: "不存在的xyz设置" } });
    expect(screen.getByTestId("settings-search-empty")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("settings-search-clear"));
    expect(screen.queryByTestId("settings-search-empty")).toBeNull();

    // 启动页回退策略：AI 停用时今日简报自动回退至所有收件箱；指定账号已删时回退首个可用账号
    expect(
      resolveStartupTarget(
        { ...DEFAULT_DESKTOP_PREFS, startupPage: "briefing" },
        { accountIds: ["acc-1"], aiEnabled: false },
      ).kind,
    ).toBe("unified");
    expect(
      resolveStartupTarget(
        { ...DEFAULT_DESKTOP_PREFS, startupPage: "account_inbox", startupAccountId: "deleted" },
        { accountIds: ["acc-2"], aiEnabled: false },
      ),
    ).toEqual({ kind: "account_inbox", accountId: "acc-2" });
  });

  it("#39：用量与存储分开展示本机空间、服务商容量与 AI 调用统计，清理前提示预计释放并执行清理", async () => {
    const acc = makeAccount({ id: "acc-1", email: "work@example.com" });
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "storage_usage") {
        return {
          databaseBytes: 2048 * 1024,
          attachmentsBytes: 5 * 1024 * 1024,
          avatarsBytes: 128 * 1024,
          totalBytes: 7 * 1024 * 1024 + 128 * 1024,
          accountCount: 1,
          attachmentFileCount: 3,
          avatarFileCount: 12,
        };
      }
      if (cmd === "get_account_quotas") {
        return [
          {
            accountId: "acc-1",
            email: "work@example.com",
            supported: false,
            usedBytes: null,
            limitBytes: null,
            checkedAtMs: 1,
            note: "服务商未提供（不以本机缓存代替）",
          },
        ];
      }
      if (cmd === "get_ai_usage_stats") {
        return {
          totalRequests: 4,
          totalEstimatedTokens: 1200,
          byProvider: [
            {
              key: "本机 CLI（codex）",
              requests: 4,
              estimatedTokens: 1200,
              hasExactBilling: false,
            },
          ],
          byTask: [
            {
              key: "summarize",
              requests: 4,
              estimatedTokens: 1200,
              hasExactBilling: false,
            },
          ],
        };
      }
      if (cmd === "clear_attachment_cache") {
        return { removedFiles: 3, freedBytes: 5 * 1024 * 1024 };
      }
      return null;
    });

    const onOpenAttachments = vi.fn();
    render(
      <>
        <StoragePanel accounts={[acc]} onOpenAttachments={onOpenAttachments} />
        <ToastViewport />
      </>,
    );

    await waitFor(() => {
      expect(screen.getByText(/清理预计释放 5.0 MB/)).toBeInTheDocument();
    });
    expect(screen.getByText("服务商未提供（不以本机缓存代替）")).toBeInTheDocument();
    expect(screen.getByTestId("storage-ai-usage")).toHaveTextContent("累计调用 4 次");

    fireEvent.click(screen.getByTestId("storage-open-attachments-btn"));
    expect(onOpenAttachments).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId("clear-attachment-cache-btn"));
    await waitFor(() => {
      expect(screen.getByTestId("storage-note")).toHaveTextContent("实际释放 5.0 MB");
    });
  });

  it("#37：应用锁遮罩在口令错误时保持锁定，校验通过后才解锁", async () => {
    invokeMock.mockImplementation(async (cmd: string, args?: { passcode?: string }) => {
      if (cmd === "has_app_lock_passcode") return true;
      if (cmd === "verify_app_lock_passcode") return args?.passcode === "8888";
      return false;
    });
    const onUnlocked = vi.fn();
    render(<AppLockOverlay locked onUnlocked={onUnlocked} />);

    const input = await screen.findByTestId("app-lock-unlock-input");
    fireEvent.change(input, { target: { value: "0000" } });
    fireEvent.click(screen.getByTestId("app-lock-unlock-submit"));

    await waitFor(() => {
      expect(screen.getByTestId("app-lock-error")).toHaveTextContent("保持锁定");
    });
    expect(onUnlocked).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: "8888" } });
    fireEvent.click(screen.getByTestId("app-lock-unlock-submit"));
    await waitFor(() => {
      expect(onUnlocked).toHaveBeenCalledTimes(1);
    });
  });

  it("#93：Touch ID 取消或不可用时给出清晰反馈并支持再次验证或口令兜底", async () => {
    let attempt = 0;
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "has_app_lock_passcode") return true;
      if (cmd === "authenticate_system_user") {
        attempt += 1;
        if (attempt === 1) {
          return {
            supported: true,
            authenticated: false,
            method: "macos_local_auth",
            status: "cancelled",
            message: "已取消 Touch ID 验证，可再次使用指纹或输入本机解锁口令解锁。",
          };
        }
        return {
          supported: false,
          authenticated: false,
          method: "passcode",
          status: "unavailable",
          message: "当前系统环境不可用 Touch ID 或系统密码验证，请使用本机解锁口令。",
        };
      }
      return false;
    });
    const onUnlocked = vi.fn();
    render(<AppLockOverlay locked onUnlocked={onUnlocked} />);

    await screen.findByTestId("app-lock-unlock-input");
    fireEvent.click(screen.getByTestId("app-lock-system-auth-btn"));
    await waitFor(() => {
      const err = screen.getByTestId("app-lock-error");
      expect(err).toHaveTextContent("已取消 Touch ID 验证");
      expect(err).toHaveAttribute("data-auth-status", "cancelled");
    });
    expect(screen.getByTestId("app-lock-system-auth-btn")).toHaveTextContent(
      "再次使用 Touch ID",
    );
    expect(onUnlocked).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("app-lock-system-auth-btn"));
    await waitFor(() => {
      const err = screen.getByTestId("app-lock-error");
      expect(err).toHaveTextContent("不可用 Touch ID");
      expect(err).toHaveAttribute("data-auth-status", "unavailable");
    });
    expect(screen.getByTestId("app-lock-unlock-input")).toBeInTheDocument();
    expect(onUnlocked).not.toHaveBeenCalled();
  });

  it("#29 & #38：替身地址管理、回复保留原身份、仅转收别名暂停发信且支持写信独立窗口", async () => {
    const acc = makeAccount({ id: "acc-1", email: "main@example.com" });
    render(<AccountAliasesSection accountId={acc.id} primaryEmail={acc.email} />);

    fireEvent.change(screen.getByTestId("alias-email-input"), {
      target: { value: "shop@example.com" },
    });
    fireEvent.click(screen.getByTestId("alias-add-btn"));
    expect(screen.getByTestId("alias-list")).toHaveTextContent("shop@example.com");

    // 增加一个仅转收别名，验证回复时不静默改用主邮箱而是拦截提醒
    saveAliasesForAccount(acc.id, [
      {
        id: "a1",
        accountId: acc.id,
        email: "shop@example.com",
        displayName: "购物专用",
        signature: "",
        status: "send_receive",
        isDefault: false,
      },
      {
        id: "a2",
        accountId: acc.id,
        email: "news-only@example.com",
        displayName: "仅订阅",
        signature: "",
        status: "forward_only",
        isDefault: false,
      },
    ]);

    const okRes = resolveReplyIdentity(acc.id, acc.email, ["shop@example.com"]);
    expect(okRes.canSend).toBe(true);
    expect(okRes.alias?.email).toBe("shop@example.com");

    const blockedRes = resolveReplyIdentity(acc.id, acc.email, ["news-only@example.com"]);
    expect(blockedRes.canSend).toBe(false);
    expect(blockedRes.warning).toContain("不会静默改用主邮箱");

    // 在 ComposePanel 中验证替身发件身份选择器 + 仅转收拦截 + 独立窗口按钮（#38）
    cleanup();
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "list_drafts") return [];
      if (cmd === "attachment_limits") {
        return {
          maxAttachmentsPerMessage: 5,
          maxAttachmentBytes: 25 * 1024 * 1024,
          maxTotalAttachmentBytes: 25 * 1024 * 1024,
        };
      }
      return null;
    });
    render(
      <ComposePanel
        accountId={acc.id}
        accountEmail={acc.email}
        seed={{
          to: "vendor@example.com",
          subject: "Re: 订单",
          identityBlocked: true,
          identityWarning: blockedRes.warning ?? undefined,
        }}
        onClose={() => {}}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId("compose-from-select")).toBeInTheDocument();
      expect(invokeMock).toHaveBeenCalledWith("list_drafts", { accountId: acc.id });
    });
    expect(screen.getByTestId("compose-identity-warning")).toHaveTextContent("不会静默改用主邮箱");
    expect(screen.getByTestId("compose-popout-btn")).toBeInTheDocument();
  });
});
