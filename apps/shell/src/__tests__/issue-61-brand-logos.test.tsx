import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const invokeMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

import { clearClientAvatarCache, isDomainAvatarEnabled } from "../avatar";
import {
  ACCOUNT_BRAND_LIST,
  resolveAccountBrand,
  resolveAccountBrandByProvider,
  resolveSenderBrand,
  SENDER_BRAND_LIST,
  type AccountBrandId,
  type SenderBrandId,
} from "../brandLogos";
import { AccountBrandIcon, SenderBrandIcon } from "../components/BrandLogo";
import SenderAvatar from "../components/SenderAvatar";
import GeneralPanel from "../components/GeneralPanel";
import FolderNav from "../components/FolderNav";
import MobileMailboxSheet from "../components/MobileMailboxSheet";
import AddAccountModal from "../components/AddAccountModal";
import type { Account, Folder, ProviderKind } from "../types";

function makeAccount(id: string, provider: ProviderKind, email: string): Account {
  return {
    id,
    email,
    provider,
    displayName: null,
    color: null,
    authKind: "password",
    server: {
      imapHost: "imap.example.com",
      imapPort: 993,
      imapTls: "implicit",
      smtpHost: "smtp.example.com",
      smtpPort: 465,
      smtpTls: "implicit",
      smtpAuth: "login",
    },
    username: email,
    secretRef: null,
    oauthClientId: null,
    syncMode: "poll",
    pollIntervalSecs: 300,
    signatureHtml: null,
    createdAt: 0,
    updatedAt: 0,
  };
}

const SAMPLE_FOLDERS: Folder[] = [
  {
    id: "f-inbox",
    name: "收件箱",
    rawName: "INBOX",
    delimiter: "/",
    uidvalidity: 1,
    lastUid: 10,
    lastSyncAt: 0,
  },
];

describe("Issue #61 离线彩色品牌 Logo 注册表与渲染", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    window.localStorage.clear();
    clearClientAvatarCache();
  });

  afterEach(() => {
    cleanup();
  });

  it("元数据表覆盖首批 11 家账号服务商和 14 家常见发件人品牌", () => {
    expect(ACCOUNT_BRAND_LIST).toHaveLength(11);
    expect(SENDER_BRAND_LIST).toHaveLength(14);
    for (const meta of [...ACCOUNT_BRAND_LIST, ...SENDER_BRAND_LIST]) {
      expect(meta.id.length).toBeGreaterThan(0);
      expect(meta.label.length).toBeGreaterThan(0);
      expect(meta.domains.length).toBeGreaterThan(0);
    }
  });

  it("正确解析全部 11 家邮箱账号服务商（含 generic 域名推断与企邮区分）", () => {
    const cases: Array<{
      provider: ProviderKind;
      email: string;
      expected: AccountBrandId | null;
    }> = [
      { provider: "google", email: "alice@gmail.com", expected: "gmail" },
      { provider: "generic", email: "alice@gmail.com", expected: "gmail" },
      { provider: "exchange", email: "alice@corp.com", expected: "outlook" },
      { provider: "generic", email: "alice@outlook.com", expected: "outlook" },
      { provider: "generic", email: "alice@hotmail.com", expected: "outlook" },
      { provider: "generic", email: "alice@live.com", expected: "outlook" },
      { provider: "generic", email: "alice@icloud.com", expected: "icloud" },
      { provider: "generic", email: "alice@me.com", expected: "icloud" },
      { provider: "tencent", email: "12345@qq.com", expected: "qq" },
      { provider: "tencent", email: "alice@foxmail.com", expected: "qq" },
      { provider: "netease_163", email: "bob@163.com", expected: "netease_163" },
      { provider: "generic", email: "bob@vip.163.com", expected: "netease_163" },
      { provider: "netease_126", email: "carol@126.com", expected: "netease_126" },
      { provider: "wo", email: "dave@wo.cn", expected: "wo" },
      { provider: "netease_enterprise", email: "hr@company.com", expected: "netease_enterprise" },
      { provider: "generic", email: "hr@qiye.163.com", expected: "netease_enterprise" },
      { provider: "tencent", email: "hr@exmail.qq.com", expected: "tencent_enterprise" },
      { provider: "generic", email: "hr@exmail.qq.com", expected: "tencent_enterprise" },
      { provider: "tencent", email: "hr@custom-corp.cn", expected: "tencent_enterprise" },
      { provider: "generic", email: "eve@yahoo.com", expected: "yahoo" },
      { provider: "generic", email: "frank@proton.me", expected: "proton" },
      { provider: "generic", email: "frank@protonmail.com", expected: "proton" },
      { provider: "generic", email: "unknown@my-selfhosted.org", expected: null },
    ];

    for (const c of cases) {
      expect(
        resolveAccountBrand({ provider: c.provider, email: c.email }),
        `${c.provider} / ${c.email}`,
      ).toBe(c.expected);
    }

    expect(resolveAccountBrandByProvider("google")).toBe("gmail");
    expect(resolveAccountBrandByProvider("exchange")).toBe("outlook");
    expect(resolveAccountBrandByProvider("generic")).toBeNull();
  });

  it("正确解析全部 14 家常见发件人官方域名及子域名", () => {
    const cases: Array<[string, SenderBrandId]> = [
      ["noreply@steampowered.com", "steam"],
      ["noreply@store.steampowered.com", "steam"],
      ["notify@steamcommunity.com", "steam"],
      ["notifications@github.com", "github"],
      ["noreply@github.com", "github"],
      ["mg@gitlab.com", "gitlab"],
      ["noreply@email.apple.com", "apple"],
      ["appleid@id.apple.com", "apple"],
      ["no-reply@accounts.google.com", "google"],
      ["noreply@google.com", "google"],
      ["account-security-noreply@accountprotection.microsoft.com", "microsoft"],
      ["noreply@microsoft.com", "microsoft"],
      ["noreply@openai.com", "openai"],
      ["auto-confirm@amazon.com", "amazon"],
      ["auto-confirm@amazon.cn", "amazon"],
      ["service@paypal.com", "paypal"],
      ["service@jd.com", "jd"],
      ["notify@taobao.com", "taobao"],
      ["service@alipay.com", "alipay"],
      ["notice@wechat.com", "wechat"],
      ["notice@weixin.qq.com", "wechat"],
      ["notice@wx.qq.com", "wechat"],
      ["noreply@bilibili.com", "bilibili"],
    ];

    for (const [email, expected] of cases) {
      expect(resolveSenderBrand(email), email).toBe(expected);
    }
  });

  it("严格防冒充：伪造显示名与仿冒域名绝不误匹配", () => {
    const spoofed = [
      "Steam Support <scam@evil.com>",
      '"support@steampowered.com" <scam@evil.com>',
      "GitHub Security <phish@evil.org>",
      "noreply@evil-steampowered.com",
      "noreply@steampowered.com.evil.com",
      "user@github.io",
      "phish@notgithub.com",
      "billing@paypal-security.com",
      "support@steampowered.com scam@evil.com",
      "invalid-address-no-at",
    ];

    for (const raw of spoofed) {
      expect(resolveSenderBrand(raw), raw).toBeNull();
    }

    invokeMock.mockResolvedValue(null);
    const { container } = render(
      <SenderAvatar email="scam@evil.com" name="Steam Support" />,
    );
    expect(container.querySelector('[data-brand="steam"]')).toBeNull();
    expect(container.querySelector("svg")).toBeNull();
  });

  it("个人免费邮箱发件人绝不误认为官方品牌", () => {
    const personalSenders = [
      "alice@gmail.com",
      "12345@qq.com",
      "bob@163.com",
      "carol@126.com",
      "user@outlook.com",
      "user@hotmail.com",
      "user@live.com",
      "tom@icloud.com",
      "tom@me.com",
      "eve@yahoo.com",
      "frank@proton.me",
      "frank@protonmail.com",
      "dave@wo.cn",
      "alice@foxmail.com",
    ];

    for (const email of personalSenders) {
      expect(resolveSenderBrand(email), email).toBeNull();
    }
  });

  it("离线零 IPC 同步渲染内置彩色品牌 SVG，关闭开关后立即回退首字母", async () => {
    const user = userEvent.setup();
    const { container } = render(
      <div>
        <SenderAvatar email="noreply@steampowered.com" name="Steam" />
        <SenderAvatar email="notifications@github.com" name="GitHub" />
        <SenderAvatar email="no-reply@accounts.google.com" name="Google" />
        <GeneralPanel />
      </div>,
    );

    const steam = container.querySelector('[data-brand="steam"]');
    const github = container.querySelector('[data-brand="github"]');
    const google = container.querySelector('[data-brand="google"]');
    expect(steam).not.toBeNull();
    expect(github).not.toBeNull();
    expect(google).not.toBeNull();

    // 确认内联 SVG 有明确 viewBox，且零 IPC 远端请求、无误导认证文案
    for (const el of [steam, github, google]) {
      const svg = el?.querySelector("svg");
      expect(svg?.getAttribute("viewBox")).toBe("0 0 24 24");
      expect(el?.getAttribute("title") ?? "").not.toMatch(/认证|verified/i);
    }
    expect(invokeMock).not.toHaveBeenCalled();

    // 关闭「品牌域名 Logo」开关后，离线品牌 SVG 同步一并回退首字母
    const sw = screen.getByTestId("domain-avatar-switch");
    expect(sw).toHaveAttribute("aria-checked", "true");
    await user.click(sw);

    expect(isDomainAvatarEnabled()).toBe(false);
    expect(container.querySelector('[data-brand="steam"]')).toBeNull();
    expect(container.querySelector('[data-brand="github"]')).toBeNull();
    expect(container.querySelector('[data-brand="google"]')).toBeNull();
    expect(container.textContent).toContain("S");
    expect(container.textContent).toContain("G");
  });

  it("多个同品牌 SVG 同时渲染时渐变 ID 彼此唯一", () => {
    const { container } = render(
      <div>
        <SenderBrandIcon brand="steam" />
        <SenderBrandIcon brand="steam" />
        <AccountBrandIcon account={{ provider: "generic", email: "a@icloud.com" }} />
        <AccountBrandIcon account={{ provider: "generic", email: "b@icloud.com" }} />
      </div>,
    );
    const grads = Array.from(container.querySelectorAll("linearGradient"));
    const ids = grads.map((g) => g.getAttribute("id"));
    expect(ids.length).toBeGreaterThanOrEqual(4);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("FolderNav / MobileMailboxSheet / AddAccountModal 正确渲染账号品牌图标与兜底", () => {
    const accounts = [
      makeAccount("a1", "google", "alice@gmail.com"),
      makeAccount("a2", "tencent", "12345@qq.com"),
      makeAccount("a3", "generic", "me@selfhosted.invalid"),
    ];

    const { container: navContainer } = render(
      <FolderNav
        title="Smail"
        subtitle="3 个邮箱"
        folders={SAMPLE_FOLDERS}
        selectedId="f-inbox"
        accounts={accounts}
        accountId="a1"
        onSelect={vi.fn()}
        onCompose={vi.fn()}
        composeDisabled={false}
        onSelectAccount={vi.fn()}
        onOpenSettings={vi.fn()}
      />,
    );
    expect(navContainer.querySelector('[data-brand="gmail"] svg')).not.toBeNull();
    expect(navContainer.querySelector('[data-brand="qq"] svg')).not.toBeNull();
    expect(navContainer.querySelector(".sidebar-account-dot")).not.toBeNull();

    const { container: sheetContainer } = render(
      <MobileMailboxSheet
        accounts={accounts}
        folders={SAMPLE_FOLDERS}
        accountId="a1"
        folderId="f-inbox"
        onSelectAccount={vi.fn()}
        onSelectFolder={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(sheetContainer.querySelector('[data-brand="gmail"] svg')).not.toBeNull();
    expect(sheetContainer.querySelector('[data-brand="qq"] svg')).not.toBeNull();

    render(
      <AddAccountModal
        open={true}
        onOpenChange={vi.fn()}
        onCreated={vi.fn()}
        onError={vi.fn()}
      />,
    );
    expect(document.querySelector('.provider-card [data-brand="netease_163"] svg')).not.toBeNull();
    expect(document.querySelector('.provider-card [data-brand="gmail"] svg')).not.toBeNull();
    expect(document.querySelector('.provider-card [data-brand="outlook"] svg')).not.toBeNull();
    // 其它（generic）保持原有占位字形兜底
    expect(document.querySelector('.provider-card[aria-label="其它"] .provider-icon')).not.toBeNull();
  });
});
