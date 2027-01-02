import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const invokeMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

import VaultSyncPanel from "../components/VaultSyncPanel";
import { makeAccount } from "../test/fixtures";

describe("VaultSyncPanel 云端备份状态", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    window.localStorage.clear();
  });

  afterEach(() => {
    cleanup();
  });

  it("初始显示未备份，上传成功后展示并持久化同步状态且绝不存密码，支持免密上传现有设置", async () => {
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "vault_connection_status") {
        return {
          connected: false,
          persisted: false,
          baseUrl: null,
          username: null,
          remoteDir: null,
        };
      }
      if (cmd === "vault_upload") {
        return {
          accountCount: 2,
          ciphertextBytes: 2048,
          persisted: true,
        };
      }
      if (cmd === "vault_quick_upload") {
        return {
          accountCount: 3,
          ciphertextBytes: 3072,
          baseUrl: "https://dav.jianguoyun.com/dav/",
          username: "user@example.com",
          remoteDir: "smail",
        };
      }
      if (cmd === "vault_clear_connection") {
        return undefined;
      }
      throw new Error(`unexpected cmd: ${cmd}`);
    });

    const user = userEvent.setup();
    const { unmount } = render(<VaultSyncPanel />);

    expect(screen.getByTestId("vault-status-pill")).toHaveTextContent("未备份");
    expect(screen.queryByTestId("vault-status-meta")).toBeNull();
    expect(screen.queryByTestId("vault-quick-upload")).toBeNull();

    await user.type(screen.getByLabelText("坚果云账号（邮箱）"), " user@example.com ");
    await user.type(screen.getByLabelText("应用密码"), " app-secret-123 ");
    await user.type(screen.getByLabelText("主密码（端到端加密密钥）"), "master-pass-xyz");
    await user.click(screen.getByRole("button", { name: "上传到坚果云" }));

    await waitFor(() => {
      expect(screen.getByTestId("vault-status-pill")).toHaveTextContent("已备份到云端");
    });

    expect(invokeMock).toHaveBeenCalledWith(
      "vault_upload",
      expect.objectContaining({
        params: {
          baseUrl: "https://dav.jianguoyun.com/dav/",
          username: "user@example.com",
          appPassword: "app-secret-123",
          remoteDir: "smail",
        },
        passphrase: "master-pass-xyz",
        appSettings: expect.objectContaining({ version: 1 }),
      }),
    );

    expect(screen.getByTestId("vault-status-server")).toHaveTextContent(
      "https://dav.jianguoyun.com/dav/",
    );
    expect(screen.getByTestId("vault-status-account")).toHaveTextContent("user@example.com");
    expect(screen.getByTestId("vault-status-last")).toHaveTextContent("已上传 2 个账户 · 含应用设置");
    expect(screen.getByTestId("vault-quick-upload")).toHaveTextContent("上传现有设置");
    expect(screen.queryByTestId("vault-config-form")).toBeNull();

    // 确认 localStorage 绝不存应用密码或主密码
    const raw = window.localStorage.getItem("smail.vault.status") ?? "";
    expect(raw).toContain("user@example.com");
    expect(raw).not.toContain("app-secret-123");
    expect(raw).not.toContain("master-pass-xyz");

    // 模拟重新打开设置 / 重启应用：后端钥匙串已保存连接状态，密码框保持为空
    unmount();
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "vault_connection_status") {
        return {
          connected: true,
          persisted: true,
          baseUrl: "https://dav.jianguoyun.com/dav/",
          username: "user@example.com",
          remoteDir: "smail",
        };
      }
      if (cmd === "vault_quick_upload") {
        return {
          accountCount: 3,
          ciphertextBytes: 3072,
          baseUrl: "https://dav.jianguoyun.com/dav/",
          username: "user@example.com",
          remoteDir: "smail",
        };
      }
      if (cmd === "vault_clear_connection") {
        return undefined;
      }
      throw new Error(`unexpected cmd: ${cmd}`);
    });

    render(<VaultSyncPanel />);
    expect(screen.getByTestId("vault-status-pill")).toHaveTextContent("已备份到云端");

    // 直接点击「上传现有设置」弹出上传选择窗，再点「确认上传」免密上传（已连接状态下自动隐藏底部 WebDAV 配置表单）
    const quickBtn = await screen.findByTestId("vault-quick-upload");
    expect(screen.queryByTestId("vault-config-form")).toBeNull();
    await user.click(quickBtn);
    await user.click(await screen.findByTestId("vault-upload-selected-btn"));
    await waitFor(() => {
      expect(screen.getByTestId("vault-status-last")).toHaveTextContent("已上传 3 个账户 · 含应用设置");
    });
    expect(invokeMock).toHaveBeenCalledWith(
      "vault_quick_upload",
      expect.objectContaining({
        appSettings: expect.objectContaining({ version: 1 }),
      }),
    );

    // 点击「退出登录」后回到未备份、清除后端凭据并重新显示 WebDAV 配置表单
    await user.click(screen.getByRole("button", { name: "退出登录" }));
    expect(screen.getByTestId("vault-status-pill")).toHaveTextContent("未备份");
    expect(screen.queryByTestId("vault-quick-upload")).toBeNull();
    expect(screen.getByTestId("vault-config-form")).toBeInTheDocument();
    expect(screen.getByLabelText("应用密码")).toHaveValue("");
    expect(screen.getByLabelText("主密码（端到端加密密钥）")).toHaveValue("");
    expect(window.localStorage.getItem("smail.vault.status")).toBeNull();
    expect(invokeMock).toHaveBeenCalledWith("vault_clear_connection");
  });

  it("已有历史状态但尚未保存凭据时提示登录一次以启用一键上传", async () => {
    window.localStorage.setItem(
      "smail.vault.status",
      JSON.stringify({
        kind: "upload",
        at: 1_700_000_000_000,
        baseUrl: "https://dav.jianguoyun.com/dav/",
        username: "old@example.com",
        remoteDir: "smail",
        accountCount: 1,
        ciphertextBytes: 1024,
      }),
    );
    invokeMock.mockResolvedValueOnce({
      connected: false,
      persisted: false,
      baseUrl: null,
      username: null,
      remoteDir: null,
    });

    render(<VaultSyncPanel />);
    expect(await screen.findByText(/免密同步/)).toBeTruthy();
    expect(screen.queryByTestId("vault-quick-upload")).toBeNull();
  });

  it("已登录状态支持免密一键拉取、按分组展示云端具体账号并勾选上传/下载", async () => {
    const user = userEvent.setup();
    const accounts = [
      makeAccount({
        id: "acc-1",
        email: "work@163.com",
        provider: "netease_163",
        displayName: "工作号",
      }),
      makeAccount({
        id: "acc-2",
        email: "test@qq.com",
        provider: "tencent",
        displayName: "测试号",
      }),
    ];

    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "vault_connection_status") {
        return {
          connected: true,
          persisted: true,
          baseUrl: "https://dav.jianguoyun.com/dav/",
          username: "user@example.com",
          remoteDir: "smail",
        };
      }
      if (cmd === "vault_preview_remote") {
        return {
          exists: true,
          updatedAtMs: 1_700_000_000_000,
          groups: ["工作"],
          accounts: [
            {
              email: "work@163.com",
              provider: "netease_163",
              displayName: "工作号",
              group: "工作",
              existsLocally: true,
            },
            {
              email: "other-device@126.com",
              provider: "netease_126",
              displayName: "另一台设备",
              group: "工作",
              existsLocally: false,
            },
          ],
        };
      }
      if (cmd === "vault_quick_import") {
        return {
          imported: 1,
          skippedExisting: [],
          withoutCredential: [],
          baseUrl: "https://dav.jianguoyun.com/dav/",
          username: "user@example.com",
          remoteDir: "smail",
          groups: ["工作"],
          accountGroups: { "other-device@126.com": "工作" },
        };
      }
      if (cmd === "vault_sync_upload") {
        return {
          accountCount: 3,
          uploadedCount: 1,
          ciphertextBytes: 2048,
          persisted: true,
          baseUrl: "https://dav.jianguoyun.com/dav/",
          username: "user@example.com",
          remoteDir: "smail",
        };
      }
      return null;
    });

    const onImported = vi.fn();
    render(<VaultSyncPanel accounts={accounts} onImported={onImported} />);

    // 1. 一级备份页清爽不平铺分组清单；点击「从云端拉取设置」弹出拉取窗口，默认全选全部云端账号
    expect(screen.queryByTestId("vault-pull-modal")).toBeNull();
    expect(screen.queryByTestId("vault-upload-modal")).toBeNull();
    const pullTrigger = await screen.findByTestId("vault-quick-import");
    await user.click(pullTrigger);
    expect(await screen.findByTestId("vault-pull-modal")).toBeInTheDocument();
    expect(await screen.findByTestId("vault-remote-group-工作")).toBeInTheDocument();
    expect(screen.getByText("other-device@126.com")).toBeInTheDocument();

    // 打开时默认全选（2 个），也可切「只选新增（1）」或直接确认拉取
    const pullSelectedBtn = screen.getByTestId("vault-pull-selected-btn");
    expect(pullSelectedBtn).toHaveTextContent("确认拉取（2）");
    await user.click(screen.getByRole("button", { name: "只选新增（1）" }));
    expect(pullSelectedBtn).toHaveTextContent("确认拉取（1）");
    await user.click(pullSelectedBtn);
    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith("vault_quick_import", {
        selectedEmails: ["other-device@126.com"],
      });
    });
    expect(onImported).toHaveBeenCalled();

    // 2. 点击「上传现有设置」弹出上传选择窗（默认全选 2 个本机账号且默认收起新建分组输入框），点击「+ 新建分组」再新建分组「个人」
    await user.click(screen.getByTestId("vault-quick-upload"));
    expect(await screen.findByTestId("vault-upload-modal")).toBeInTheDocument();
    expect(screen.getByTestId("vault-upload-selected-btn")).toHaveTextContent("确认上传（2）");
    expect(screen.queryByTestId("vault-new-group-input")).toBeNull();
    await user.click(screen.getByTestId("vault-toggle-new-group-btn"));
    await user.type(screen.getByTestId("vault-new-group-input"), "个人");
    await user.click(screen.getByTestId("vault-add-group-btn"));
    await user.selectOptions(screen.getByTestId("vault-assign-group-test@qq.com"), "个人");
    expect(screen.getByTestId("vault-local-group-个人")).toBeInTheDocument();

    // 取消勾选 work@163.com，仅上传 test@qq.com
    const localPane = screen.getByTestId("vault-local-pane");
    const workRow = within(localPane).getByText("work@163.com").closest("label")!;
    await user.click(workRow);
    const uploadSelectedBtn = screen.getByTestId("vault-upload-selected-btn");
    expect(uploadSelectedBtn).toHaveTextContent("确认上传（1）");
    await user.click(uploadSelectedBtn);

    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith(
        "vault_sync_upload",
        expect.objectContaining({
          selectedEmails: ["test@qq.com"],
          accountGroups: {
            "work@163.com": "工作",
            "test@qq.com": "个人",
          },
          groups: ["工作", "个人"],
          mergeRemote: true,
          appSettings: expect.objectContaining({ version: 1 }),
        }),
      );
    });
  });

  it("跨端应用设置与通讯录支持随云端拉取同步生效，且不覆盖本机远程图片与通知设置", async () => {
    const user = userEvent.setup();
    window.localStorage.setItem("smail.autoLoadRemoteImages", "true");
    window.localStorage.setItem(
      "smail.notification_settings",
      JSON.stringify({ enabled: true, dndEnabled: false }),
    );
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "vault_connection_status") {
        return {
          connected: true,
          persisted: true,
          baseUrl: "https://dav.jianguoyun.com/dav/",
          username: "user@example.com",
          remoteDir: "smail",
        };
      }
      if (cmd === "vault_preview_remote") {
        return {
          exists: true,
          updatedAtMs: 1_700_000_000_000,
          groups: [],
          hasAppSettings: true,
          accounts: [
            {
              email: "a@163.com",
              provider: "netease_163",
              displayName: null,
              group: null,
              existsLocally: false,
            },
          ],
        };
      }
      if (cmd === "vault_quick_import") {
        return {
          imported: 1,
          skippedExisting: [],
          withoutCredential: [],
          baseUrl: "https://dav.jianguoyun.com/dav/",
          username: "user@example.com",
          remoteDir: "smail",
          groups: [],
          accountGroups: {},
          appSettings: {
            version: 1,
            appearance: { theme: "dark", glass: true },
            readingPrefs: {
              autoLoadRemoteImages: false,
              listPaneWidth: 420,
            },
            notifications: {
              enabled: false,
              dndEnabled: true,
            },
            contacts: [
              {
                id: "ct-cloud-1",
                name: "张三",
                email: "zhangsan@example.com",
                group: "工作",
              },
            ],
          },
        };
      }
      return null;
    });

    render(<VaultSyncPanel />);
    await user.click(await screen.findByTestId("vault-quick-import"));
    await user.click(await screen.findByTestId("vault-pull-selected-btn"));

    await waitFor(() => {
      expect(window.localStorage.getItem("smail.listPaneWidth")).toBe("420");
      expect(document.documentElement.dataset.theme).toBe("dark");
      expect(document.documentElement.dataset.glass).toBe("true");
      expect(window.localStorage.getItem("smail.contacts")).toContain("zhangsan@example.com");
      // 远程图片与通知按设备独立保存，绝不被云端覆盖
      expect(window.localStorage.getItem("smail.autoLoadRemoteImages")).toBe("true");
      expect(window.localStorage.getItem("smail.notification_settings")).toContain(
        '"enabled":true',
      );
    });
  });
});
