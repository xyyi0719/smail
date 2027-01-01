import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { openUrl } from "@tauri-apps/plugin-opener";

const invokeMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

import AddAccountModal from "../components/AddAccountModal";
import {
  buildSanitizedTroubleshootPayload,
  classifySetupFailure,
  formatTroubleshootPrompt,
  getAuthCodeGuide,
  matchProviderByEmail,
  sanitizeErrorForDiagnostics,
} from "../providerAutoMatch";

describe("Issue #91：邮箱域名离线匹配与脱敏诊断引擎", () => {
  it("覆盖常见个人与企业邮箱域名的自动匹配", () => {
    expect(matchProviderByEmail("alice@qq.com")).toMatchObject({
      matched: true,
      provider: "tencent",
      displayLabel: "QQ 邮箱",
      server: { imapHost: "imap.qq.com", imapPort: 993, smtpHost: "smtp.qq.com", smtpPort: 465 },
    });
    expect(matchProviderByEmail("bob@foxmail.com")).toMatchObject({
      matched: true,
      provider: "tencent",
    });
    expect(matchProviderByEmail("vip@vip.qq.com")).toMatchObject({
      matched: true,
      provider: "tencent",
    });
    expect(matchProviderByEmail("hr@exmail.qq.com")).toMatchObject({
      matched: true,
      provider: "tencent",
      displayLabel: "腾讯企业邮",
      server: { imapHost: "imap.exmail.qq.com", smtpHost: "smtp.exmail.qq.com" },
    });
    expect(matchProviderByEmail("a@163.com")).toMatchObject({
      matched: true,
      provider: "netease_163",
    });
    expect(matchProviderByEmail("a@vip.163.com")).toMatchObject({
      matched: true,
      provider: "netease_163",
    });
    expect(matchProviderByEmail("a@126.com")).toMatchObject({
      matched: true,
      provider: "netease_126",
      server: { imapHost: "imap.126.com", smtpHost: "smtp.126.com" },
    });
    expect(matchProviderByEmail("a@vip.126.com")).toMatchObject({
      matched: true,
      provider: "netease_126",
    });
    expect(matchProviderByEmail("a@wo.cn")).toMatchObject({
      matched: true,
      provider: "wo",
    });
    expect(matchProviderByEmail("a@qiye.163.com")).toMatchObject({
      matched: true,
      provider: "netease_enterprise",
    });
    expect(matchProviderByEmail("a@gmail.com")).toMatchObject({
      matched: true,
      provider: "google",
    });
    expect(matchProviderByEmail("a@googlemail.com")).toMatchObject({
      matched: true,
      provider: "google",
    });
    for (const domain of ["outlook.com", "hotmail.com", "live.com", "msn.com", "outlook.cn"]) {
      expect(matchProviderByEmail(`user@${domain}`)).toMatchObject({
        matched: true,
        provider: "exchange",
        server: {
          imapHost: "outlook.office365.com",
          imapPort: 993,
          smtpHost: "smtp.office365.com",
          smtpPort: 587,
          smtpTls: "starttls",
        },
      });
    }
    for (const domain of ["icloud.com", "me.com", "mac.com"]) {
      expect(matchProviderByEmail(`user@${domain}`)).toMatchObject({
        matched: true,
        provider: "generic",
        displayLabel: "iCloud 邮箱",
        server: {
          imapHost: "imap.mail.me.com",
          imapPort: 993,
          smtpHost: "smtp.mail.me.com",
          smtpPort: 587,
          smtpTls: "starttls",
        },
      });
    }
    for (const domain of ["yahoo.com", "ymail.com"]) {
      expect(matchProviderByEmail(`user@${domain}`)).toMatchObject({
        matched: true,
        provider: "generic",
        server: { imapHost: "imap.mail.yahoo.com", smtpHost: "smtp.mail.yahoo.com" },
      });
    }
  });

  it("未识别域名返回 matched: false 且不返回服务器预设", () => {
    const res = matchProviderByEmail("alice@corp.internal.example");
    expect(res.matched).toBe(false);
    expect(res.domain).toBe("corp.internal.example");
    expect(res.server).toBeNull();
  });

  it("授权码分步指南覆盖主要服务商并返回 3 步说明", () => {
    expect(getAuthCodeGuide("tencent", "qq.com").steps).toHaveLength(3);
    expect(getAuthCodeGuide("tencent", "exmail.qq.com").title).toContain("腾讯企业邮");
    expect(getAuthCodeGuide("netease_163", "163.com").steps).toHaveLength(3);
    expect(getAuthCodeGuide("google", "gmail.com").officialUrl).toContain("google.com");
    expect(getAuthCodeGuide("generic", "icloud.com").title).toContain("iCloud");
    expect(getAuthCodeGuide("exchange", "outlook.com").steps).toHaveLength(3);
    expect(getAuthCodeGuide("wo", "wo.cn").steps).toHaveLength(3);
  });

  it("错误分类能准确区分授权失败、超时、TLS 错误与未知错误", () => {
    expect(classifySetupFailure("535 Authentication failed: bad auth code").category).toBe(
      "auth_failed",
    );
    expect(classifySetupFailure("Connection timed out while connecting to imap.gmail.com").category).toBe(
      "timeout",
    );
    expect(classifySetupFailure("TLS handshake failed: x509 certificate error").category).toBe(
      "tls_error",
    );
    expect(classifySetupFailure("something unexpected happened").category).toBe("unknown");
  });

  it("脱敏载荷绝不泄漏密码、授权码、令牌、完整邮箱或原始长日志", () => {
    const secret = "S3cr3t-Auth-Code-9999";
    const gmailPass = "abcd efgh ijkl mnop";
    const rawError =
      `LOGIN alice.secret@qq.com ${secret} failed; ` +
      `token=sk-live1234567890abcdef auth_code=${secret} ` +
      `appPass=${gmailPass} mailbox=alice.secret@qq.com ` +
      "detail=" + "X".repeat(300);

    const payload = buildSanitizedTroubleshootPayload({
      email: "alice.secret@qq.com",
      provider: "tencent",
      providerLabel: "QQ 邮箱",
      failedStep: "创建账户与连接配置",
      rawError,
      imapHost: "imap.qq.com",
      imapPort: 993,
      imapTls: "implicit",
      smtpHost: "smtp.qq.com",
      smtpPort: 465,
      smtpTls: "implicit",
      credential: secret,
      username: "alice.secret@qq.com",
    });

    expect(Object.keys(payload).sort()).toEqual([
      "domainOnly",
      "errorCategory",
      "failedStep",
      "imapPort",
      "imapTls",
      "providerLabel",
      "sanitizedError",
      "smtpPort",
      "smtpTls",
    ]);
    expect(payload.domainOnly).toBe("qq.com");

    const serialized = `${JSON.stringify(payload)}\n${formatTroubleshootPrompt(payload)}`;
    expect(serialized).not.toContain(secret);
    expect(serialized).not.toContain("alice.secret@qq.com");
    expect(serialized).not.toContain("alice.secret");
    expect(serialized).not.toContain("sk-live1234567890abcdef");
    expect(serialized).not.toContain(gmailPass);
    expect(payload.sanitizedError.length).toBeLessThanOrEqual(241);

    const sanitizedCompact = sanitizeErrorForDiagnostics(
      "bad secret abcdefghijklmnop for user@gmail.com",
      ["abcd efgh ijkl mnop", "user@gmail.com"],
    );
    expect(sanitizedCompact).not.toContain("abcdefghijklmnop");
    expect(sanitizedCompact).not.toContain("user@gmail.com");
  });
});

describe("Issue #91：AddAccountModal 智能匹配、指引与脱敏 AI 求助流程", () => {
  beforeEach(() => {
    invokeMock.mockReset();
  });

  afterEach(() => {
    cleanup();
  });

  it("关闭 AI 时输入常见邮箱自动匹配并完成添加，且不触碰 AI 授权", async () => {
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "create_account") {
        return { id: "acc-qq", email: "alice@qq.com", provider: "tencent" };
      }
      if (cmd === "save_credential") return undefined;
      return undefined;
    });

    const onCreated = vi.fn();
    const onOpenChange = vi.fn();
    const user = userEvent.setup();
    render(
      <AddAccountModal
        open
        onOpenChange={onOpenChange}
        onCreated={onCreated}
        onError={vi.fn()}
      />,
    );

    const smartInput = screen.getByTestId("smart-email-input");
    await user.type(smartInput, "alice@qq.com");
    expect(screen.getByTestId("smart-match-banner")).toHaveTextContent(
      "已自动匹配 QQ 邮箱 · imap.qq.com:993",
    );

    await user.click(screen.getByTestId("smart-email-continue"));
    expect(screen.getByRole("heading", { name: "添加 QQ 邮箱" })).toBeVisible();
    expect(screen.getByLabelText("邮箱")).toHaveValue("alice@qq.com");

    await user.type(screen.getByLabelText("授权码"), "qq-auth-code-1234");
    await user.click(screen.getByRole("button", { name: "添加账户" }));

    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith("create_account", {
        request: expect.objectContaining({
          email: "alice@qq.com",
          provider: "tencent",
          imapHost: "imap.qq.com",
          imapPort: 993,
          smtpHost: "smtp.qq.com",
          smtpPort: 465,
        }),
      });
    });
    expect(invokeMock).toHaveBeenCalledWith("save_credential", {
      accountId: "acc-qq",
      credential: "qq-auth-code-1234",
    });
    expect(onCreated).toHaveBeenCalledWith(
      expect.objectContaining({ id: "acc-qq" }),
      true,
    );
    expect(invokeMock).not.toHaveBeenCalledWith("run_ai_task", expect.anything());
    expect(invokeMock).not.toHaveBeenCalledWith("save_ai_settings", expect.anything());
  });

  it("未识别企业域名自动展开高级设置并允许手动配置", async () => {
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "create_account") {
        return { id: "acc-corp", email: "bob@corp.example.org", provider: "generic" };
      }
      return undefined;
    });

    const user = userEvent.setup();
    render(
      <AddAccountModal open onOpenChange={vi.fn()} onCreated={vi.fn()} onError={vi.fn()} />,
    );

    await user.type(screen.getByTestId("smart-email-input"), "bob@corp.example.org");
    expect(screen.getByTestId("smart-match-banner")).toHaveTextContent("暂未识别");
    await user.click(screen.getByTestId("smart-email-continue"));

    expect(screen.getByRole("button", { name: "高级设置" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    await user.type(screen.getByLabelText(/IMAP 服务器/), "mail.corp.example.org");
    await user.type(screen.getByLabelText(/SMTP 服务器/), "smtp.corp.example.org");
    await user.click(screen.getByRole("button", { name: "添加账户" }));

    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith("create_account", {
        request: expect.objectContaining({
          email: "bob@corp.example.org",
          provider: "generic",
          imapHost: "mail.corp.example.org",
          smtpHost: "smtp.corp.example.org",
        }),
      });
    });
  });

  it("点击「授权码在哪里？」展开分步指南并安全打开官方入口", async () => {
    const user = userEvent.setup();
    render(
      <AddAccountModal open onOpenChange={vi.fn()} onCreated={vi.fn()} onError={vi.fn()} />,
    );

    await user.type(screen.getByTestId("smart-email-input"), "me@gmail.com");
    await user.click(screen.getByTestId("smart-email-continue"));

    expect(screen.queryByTestId("auth-guide-panel")).toBeNull();
    await user.click(screen.getByTestId("auth-guide-toggle"));

    const panel = screen.getByTestId("auth-guide-panel");
    expect(panel).toBeVisible();
    expect(panel).toHaveTextContent("两步验证");

    await user.click(screen.getByRole("button", { name: /打开 Google 应用专用密码页/ }));
    expect(vi.mocked(openUrl)).toHaveBeenCalledWith("https://myaccount.google.com/apppasswords");
  });

  it("未启用 AI 时，授权失败与连接超时展示不同本地排查建议且不调用 run_ai_task", async () => {
    let failMessage = "535 Authentication failed: invalid auth code";
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "create_account") throw new Error(failMessage);
      if (cmd === "get_ai_settings") return { enabled: false };
      return undefined;
    });

    const user = userEvent.setup();
    render(
      <AddAccountModal open onOpenChange={vi.fn()} onCreated={vi.fn()} onError={vi.fn()} />,
    );

    await user.type(screen.getByTestId("smart-email-input"), "alice@qq.com");
    await user.click(screen.getByTestId("smart-email-continue"));
    await user.type(screen.getByLabelText("授权码"), "secret-code-123");
    await user.click(screen.getByRole("button", { name: "添加账户" }));

    await waitFor(() => {
      expect(screen.getByTestId("setup-failure-card")).toBeVisible();
    });
    expect(screen.getByTestId("setup-failure-card")).toHaveTextContent("身份验证失败");

    await user.click(screen.getByTestId("troubleshoot-help-btn"));
    await waitFor(() => {
      expect(screen.getByTestId("troubleshoot-local-guide")).toBeVisible();
    });
    expect(screen.getByTestId("troubleshoot-local-guide")).toHaveTextContent("IMAP/SMTP 服务");
    expect(invokeMock).not.toHaveBeenCalledWith("run_ai_task", expect.anything());

    // 改为连接超时重试，验证展示网络/代理类排查建议。
    failMessage = "Connection timed out after 15s";
    await user.click(screen.getByTestId("setup-retry-btn"));
    await waitFor(() => {
      expect(screen.getByTestId("setup-failure-card")).toHaveTextContent("网络连接失败或超时");
    });
    await user.click(screen.getByTestId("troubleshoot-help-btn"));
    await waitFor(() => {
      expect(screen.getByTestId("troubleshoot-local-guide")).toHaveTextContent("网络与代理");
    });
    expect(invokeMock).not.toHaveBeenCalledWith("run_ai_task", expect.anything());
  });

  it("启用 AI 时先预览脱敏内容；取消求助零请求；确认求助绝不发送凭据或完整邮箱且不授予读信权限", async () => {
    const authCode = "MY-SUPER-SECRET-AUTH-9988";
    const fullEmail = "private.alice@qq.com";
    let shouldFail = true;

    invokeMock.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd === "create_account") {
        if (shouldFail) {
          throw new Error(
            `LOGIN ${fullEmail} ${authCode} failed: 535 Authentication failed password=${authCode}`,
          );
        }
        return { id: "acc-alice", email: fullEmail, provider: "tencent" };
      }
      if (cmd === "get_ai_settings") {
        return {
          enabled: true,
          provider: "custom_api",
          apiModel: "gpt-4o-mini",
          allowedAccountIds: [],
        };
      }
      if (cmd === "run_ai_task") {
        const req = args?.request as Record<string, unknown>;
        return {
          output: `建议核对 QQ 邮箱 IMAP 开关（收到长度 ${String(req.prompt ?? "").length}）。`,
          modelOrCli: "gpt-4o-mini",
        };
      }
      if (cmd === "save_credential") return undefined;
      return undefined;
    });

    const user = userEvent.setup();
    render(
      <AddAccountModal open onOpenChange={vi.fn()} onCreated={vi.fn()} onError={vi.fn()} />,
    );

    await user.type(screen.getByTestId("smart-email-input"), fullEmail);
    await user.click(screen.getByTestId("smart-email-continue"));
    await user.type(screen.getByLabelText("授权码"), authCode);
    await user.click(screen.getByRole("button", { name: "添加账户" }));

    await waitFor(() => {
      expect(screen.getByTestId("setup-failure-card")).toBeVisible();
    });
    // 卡片上也不回显明文凭据或完整邮箱
    expect(screen.getByTestId("setup-failure-card").textContent).not.toContain(authCode);
    expect(screen.getByTestId("setup-failure-card").textContent).not.toContain(fullEmail);

    // 点「帮我解决」必须先展示预览框，而非直接发请求
    await user.click(screen.getByTestId("troubleshoot-help-btn"));
    await waitFor(() => {
      expect(screen.getByTestId("troubleshoot-preview")).toBeVisible();
    });
    const previewText = screen.getByTestId("troubleshoot-preview").textContent ?? "";
    expect(previewText).toContain("自定义 API（gpt-4o-mini）");
    expect(previewText).toContain("qq.com");
    expect(previewText).not.toContain(authCode);
    expect(previewText).not.toContain(fullEmail);
    expect(invokeMock).not.toHaveBeenCalledWith("run_ai_task", expect.anything());

    // 取消求助：零 run_ai_task 调用，表单内容完整保留
    await user.click(screen.getByTestId("troubleshoot-cancel-btn"));
    expect(screen.queryByTestId("troubleshoot-preview")).toBeNull();
    expect(invokeMock).not.toHaveBeenCalledWith("run_ai_task", expect.anything());
    expect(screen.getByLabelText("邮箱")).toHaveValue(fullEmail);
    expect(screen.getByLabelText("授权码")).toHaveValue(authCode);

    // 重新打开预览并确认求助
    await user.click(screen.getByTestId("troubleshoot-help-btn"));
    await waitFor(() => {
      expect(screen.getByTestId("troubleshoot-preview")).toBeVisible();
    });
    await user.click(screen.getByTestId("troubleshoot-confirm-btn"));

    await waitFor(() => {
      expect(screen.getByTestId("troubleshoot-ai-result")).toBeVisible();
    });
    expect(screen.getByTestId("troubleshoot-ai-result")).toHaveTextContent("建议核对 QQ 邮箱 IMAP 开关");

    const aiCalls = invokeMock.mock.calls.filter(([cmd]) => cmd === "run_ai_task");
    expect(aiCalls).toHaveLength(1);
    const aiRequest = (aiCalls[0]?.[1] as { request: Record<string, unknown> }).request;
    expect(aiRequest.accountId).toBeNull();
    expect(aiRequest.contextSubject).toBeNull();
    expect(aiRequest.contextFrom).toBeNull();
    expect(aiRequest.contextBody).toBeNull();
    const promptStr = String(aiRequest.prompt);
    expect(promptStr).toContain("qq.com");
    expect(promptStr).not.toContain(authCode);
    expect(promptStr).not.toContain(fullEmail);
    expect(promptStr).not.toContain("private.alice");

    // 表单数据仍在，重试成功后绝不自动调用 save_ai_settings 授予 AI 读信权限
    expect(screen.getByLabelText("邮箱")).toHaveValue(fullEmail);
    shouldFail = false;
    await user.click(screen.getByTestId("setup-retry-btn"));
    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith("save_credential", {
        accountId: "acc-alice",
        credential: authCode,
      });
    });
    expect(invokeMock).not.toHaveBeenCalledWith("save_ai_settings", expect.anything());
  });
});
