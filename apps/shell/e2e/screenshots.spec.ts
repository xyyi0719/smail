import { test } from "./harness";

/**
 * README / 文档标准测试截图脚本（基于真实 v0.5.2 前端界面 + 脱敏测试数据）。
 *
 * 复用 `harness.ts` 的假后端（`e2e/daemon.ts` 注入 `window.__TAURI_INTERNALS__`），
 * 渲染出来的布局、组件、字号、图标与真实安装包完全一致，不含任何真实个人邮件隐私。
 */
const OUT = "../../docs/screenshots";

const DEMO_ACCOUNTS = [
  {
    id: "acc-163",
    email: "alex.lin@163.com",
    provider: "netease_163",
    displayName: "alex.lin",
    color: null,
    authKind: "password",
    server: {
      imapHost: "imap.163.com",
      imapPort: 993,
      imapTls: "implicit",
      smtpHost: "smtp.163.com",
      smtpPort: 465,
      smtpTls: "implicit",
      smtpAuth: "login",
    },
    username: "alex.lin@163.com",
    secretRef: "cred-163",
    oauthClientId: null,
    syncMode: "poll",
    pollIntervalSecs: 300,
    signatureHtml: null,
    createdAt: 1_767_225_600_000,
    updatedAt: 1_767_225_600_000,
  },
  {
    id: "acc-qq",
    email: "alex.dev@qq.com",
    provider: "tencent",
    displayName: "alex.dev",
    color: null,
    authKind: "password",
    server: {
      imapHost: "imap.qq.com",
      imapPort: 993,
      imapTls: "implicit",
      smtpHost: "smtp.qq.com",
      smtpPort: 465,
      smtpTls: "implicit",
      smtpAuth: "login",
    },
    username: "alex.dev@qq.com",
    secretRef: "cred-qq",
    oauthClientId: null,
    syncMode: "poll",
    pollIntervalSecs: 300,
    signatureHtml: null,
    createdAt: 1_767_225_600_000,
    updatedAt: 1_767_225_600_000,
  },
  {
    id: "acc-gmail",
    email: "alex.open@gmail.com",
    provider: "google",
    displayName: "开源协作",
    color: null,
    authKind: "password",
    server: {
      imapHost: "imap.gmail.com",
      imapPort: 993,
      imapTls: "implicit",
      smtpHost: "smtp.gmail.com",
      smtpPort: 465,
      smtpTls: "implicit",
      smtpAuth: "login",
    },
    username: "alex.open@gmail.com",
    secretRef: "cred-gmail",
    oauthClientId: null,
    syncMode: "poll",
    pollIntervalSecs: 300,
    signatureHtml: null,
    createdAt: 1_767_225_600_000,
    updatedAt: 1_767_225_600_000,
  },
];

const DEMO_FOLDERS = [
  { id: "f-inbox", name: "收件箱", rawName: "INBOX", delimiter: "/", uidvalidity: 1, lastUid: 206, lastSyncAt: 1_767_320_000_000, role: "inbox" },
  { id: "f-drafts", name: "草稿箱", rawName: "Drafts", delimiter: "/", uidvalidity: 1, lastUid: 12, lastSyncAt: 1_767_320_000_000, role: "drafts" },
  { id: "f-sent", name: "已发送", rawName: "Sent", delimiter: "/", uidvalidity: 1, lastUid: 88, lastSyncAt: 1_767_320_000_000, role: "sent" },
  { id: "f-trash", name: "已删除", rawName: "Trash", delimiter: "/", uidvalidity: 1, lastUid: 5, lastSyncAt: 1_767_320_000_000, role: "trash" },
  { id: "f-junk", name: "垃圾箱", rawName: "Junk", delimiter: "/", uidvalidity: 1, lastUid: 2, lastSyncAt: 1_767_320_000_000, role: "junk" },
];

const NOW = Date.now();
const HOUR = 3600_000;
const DAY = 24 * HOUR;

const DEMO_MESSAGES = [
  {
    id: "m-206",
    accountId: "acc-163",
    folderId: "f-inbox",
    uid: 206,
    uidvalidity: 1,
    messageId: "<release-052@smail.dev>",
    subject: "Smail v0.5.2 发布前检查清单与各端构建结果",
    snippet: "Linux / Windows / Android 回归测试已全部通过，附件含性能与安全审计摘要…",
    from: [{ name: "陈思远", email: "siyuan@studio.dev" }],
    to: [{ name: "Alex Lin", email: "alex.lin@163.com" }],
    cc: [{ name: "产品设计组", email: "design@studio.dev" }],
    bcc: [],
    dateSent: NOW - 18 * 60_000,
    internalDate: NOW - 18 * 60_000,
    flags: 4, // 未读 + 星标
    size: 4820,
    hasAttachment: true,
    createdAt: NOW - 18 * 60_000,
    updatedAt: NOW - 18 * 60_000,
  },
  {
    id: "m-205",
    accountId: "acc-163",
    folderId: "f-inbox",
    uid: 205,
    uidvalidity: 1,
    messageId: "<design-review@smail.dev>",
    subject: "设置面板分组交互与移动端单行排版确认",
    snippet: "桌面侧栏按「账号与通讯 / 外观与智能 / 连接与数据」分组后层次清晰很多…",
    from: [{ name: "林语微", email: "yuwei@studio.dev" }],
    to: [{ name: "Alex Lin", email: "alex.lin@163.com" }],
    cc: [],
    bcc: [],
    dateSent: NOW - 2 * HOUR,
    internalDate: NOW - 2 * HOUR,
    flags: 0, // 未读
    size: 2340,
    hasAttachment: false,
    createdAt: NOW - 2 * HOUR,
    updatedAt: NOW - 2 * HOUR,
  },
  {
    id: "m-204",
    accountId: "acc-163",
    folderId: "f-inbox",
    uid: 204,
    uidvalidity: 1,
    messageId: "<github-ci@github.com>",
    subject: "[xyyi0719/smail] Release v0.5.2 workflow ready",
    snippet: "Rust workspace clippy & 364 frontend tests passed with zero warnings.",
    from: [{ name: "GitHub Actions", email: "notifications@github.com" }],
    to: [{ name: "Alex Lin", email: "alex.lin@163.com" }],
    cc: [],
    bcc: [],
    dateSent: NOW - 5 * HOUR,
    internalDate: NOW - 5 * HOUR,
    flags: 1, // 已读
    size: 1890,
    hasAttachment: false,
    createdAt: NOW - 5 * HOUR,
    updatedAt: NOW - 5 * HOUR,
  },
  {
    id: "m-203",
    accountId: "acc-163",
    folderId: "f-inbox",
    uid: 203,
    uidvalidity: 1,
    messageId: "<nutstore-sync@jianguoyun.com>",
    subject: "WebDAV 端到端加密同步说明与设备清单",
    snippet: "已支持按账号分组与独立勾选「外观与阅读 / 发信偏好 / 通讯录」同步…",
    from: [{ name: "云同步助手", email: "sync@cloudnote.cn" }],
    to: [{ name: "Alex Lin", email: "alex.lin@163.com" }],
    cc: [],
    bcc: [],
    dateSent: NOW - DAY - 2 * HOUR,
    internalDate: NOW - DAY - 2 * HOUR,
    flags: 5, // 已读 + 星标
    size: 3120,
    hasAttachment: false,
    createdAt: NOW - DAY - 2 * HOUR,
    updatedAt: NOW - DAY - 2 * HOUR,
  },
  {
    id: "m-202",
    accountId: "acc-163",
    folderId: "f-inbox",
    uid: 202,
    uidvalidity: 1,
    messageId: "<invoice-2027@cloud.example.com>",
    subject: "2027 年 1 月云主机账单与电子发票",
    snippet: "本期账单已自动结算，PDF 电子发票已附在邮件附件中，请查收。",
    from: [{ name: "云服务账单中心", email: "billing@cloud.example.com" }],
    to: [{ name: "Alex Lin", email: "alex.lin@163.com" }],
    cc: [],
    bcc: [],
    dateSent: NOW - 2 * DAY,
    internalDate: NOW - 2 * DAY,
    flags: 1,
    size: 1620,
    hasAttachment: true,
    createdAt: NOW - 2 * DAY,
    updatedAt: NOW - 2 * DAY,
  },
  {
    id: "m-201",
    accountId: "acc-163",
    folderId: "f-inbox",
    uid: 201,
    uidvalidity: 1,
    messageId: "<weekly-notes@studio.dev>",
    subject: "本周工程周报：IDLE 会话复用与移动端耗电优化",
    snippet: "通过复用心跳连接与后台省电调度，待机重连次数与电量占用均显著下降。",
    from: [{ name: "周明远", email: "mingyuan@studio.dev" }],
    to: [{ name: "Alex Lin", email: "alex.lin@163.com" }],
    cc: [],
    bcc: [],
    dateSent: NOW - 4 * DAY,
    internalDate: NOW - 4 * DAY,
    flags: 1,
    size: 2740,
    hasAttachment: false,
    createdAt: NOW - 4 * DAY,
    updatedAt: NOW - 4 * DAY,
  },
];

const DEMO_BODY_206 = {
  messageId: "<release-052@smail.dev>",
  textPlain:
    "Hi Alex，v0.5.2 发布前的全端验证已全部完成：安全加固、性能与省电优化以及跨端设置体验都已通过验收。",
  htmlSafe: `
    <div style="font-size:14.5px;line-height:1.75;color:inherit;">
      <p style="margin:0 0 14px;">Hi Alex，</p>
      <p style="margin:0 0 14px;">
        <strong>Smail v0.5.2</strong> 发布前的全端验证与回归测试已全部完成，重点改动摘要如下：
      </p>
      <ul style="margin:0 0 16px;padding-left:20px;">
        <li style="margin-bottom:6px;"><strong>安全加固</strong>：封堵 HTML 内联图片哨兵绕过、本机 Agent CLI 锁定只读沙箱、应用锁升级 Argon2id 口令哈希、MCP 增加 Host/Origin 校验与附件防直启拦截。</li>
        <li style="margin-bottom:6px;"><strong>性能与省电</strong>：SQL 索引点查替代全文件夹扫描、IDLE 会话复用砍半 TLS 握手、新增后台省电模式与虚拟列表按行节流。</li>
        <li style="margin-bottom:6px;"><strong>跨端体验统一</strong>：桌面与移动端共享设置分组、云同步支持按账号分组及独立勾选应用设置与通讯录，三栏列宽支持自由拖拽。</li>
      </ul>
      <div style="padding:12px 14px;border-radius:10px;background:rgba(37,99,235,0.08);border:1px solid rgba(37,99,235,0.18);margin:0 0 16px;">
        <div style="font-weight:600;margin-bottom:4px;">构建与验收状态</div>
        <div style="font-size:13px;opacity:0.9;">Rust 全仓单测 &amp; Clippy 0 警告 · 前端 61 套件 364/364 全绿 · Linux / Windows / Android 真机复核通过</div>
      </div>
      <p style="margin:0;">确认无误后即可触发 GitHub Release 打包发布。<br/>—— 思远</p>
    </div>
  `,
  charset: "utf-8",
};

const DEMO_ATTACHMENTS = {
  "m-206": [
    {
      id: "att-1",
      filename: "Smail-v0.5.2-安全与性能验收报告.pdf",
      contentType: "application/pdf",
      size: 428_540,
      isInline: false,
      downloaded: true,
      localPath: "/home/alex/Downloads/Smail-v0.5.2-安全与性能验收报告.pdf",
    },
  ],
};

test.use({
  deviceScaleFactor: 2,
  config: {
    accounts: DEMO_ACCOUNTS,
    folders: DEMO_FOLDERS,
    messages: DEMO_MESSAGES,
    body: DEMO_BODY_206,
    bodiesByUid: { 206: DEMO_BODY_206 },
    attachmentsByMessageId: DEMO_ATTACHMENTS,
  },
});

async function prepareCleanFonts(page: import("@playwright/test").Page) {
  // Linux 无头环境下优先使用 Noto Sans CJK SC，避免缺字时回落到全角等宽数字
  await page.addStyleTag({
    content: `
      :root, body, button, input, select, textarea {
        font-family: "Noto Sans CJK SC", "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif !important;
      }
      .tabular, time {
        font-family: "Noto Sans CJK SC", "Inter", -apple-system, sans-serif !important;
        font-variant-numeric: tabular-nums;
      }
    `,
  });
}

test("截图：桌面三栏浅色主界面", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 820 });
  await page.addInitScript(() => {
    window.localStorage.setItem("smail.onboarding.done", "true");
    window.localStorage.setItem(
      "smail.appearance.v1",
      JSON.stringify({ theme: "light", accent: "blue", glass: true }),
    );
  });
  await page.goto("/");
  await prepareCleanFonts(page);
  await page.locator(".message-item").first().waitFor({ timeout: 10_000 });
  await page.locator(".message-item").first().click();
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${OUT}/01-mailbox.png`, fullPage: false });
});

test("截图：桌面深色模式", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 820 });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.addInitScript(() => {
    window.localStorage.setItem("smail.onboarding.done", "true");
    window.localStorage.setItem(
      "smail.appearance.v1",
      JSON.stringify({ theme: "dark", accent: "blue", glass: true }),
    );
  });
  await page.goto("/");
  await prepareCleanFonts(page);
  await page.locator(".message-item").first().waitFor({ timeout: 10_000 });
  await page.locator(".message-item").first().click();
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${OUT}/04-dark.png`, fullPage: false });
});

test("截图：桌面写信面板", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 820 });
  await page.addInitScript(() => {
    window.localStorage.setItem("smail.onboarding.done", "true");
    window.localStorage.setItem(
      "smail.appearance.v1",
      JSON.stringify({ theme: "light", accent: "blue", glass: true }),
    );
  });
  await page.goto("/");
  await prepareCleanFonts(page);
  await page.locator(".message-item").first().waitFor({ timeout: 10_000 });
  await page.getByRole("button", { name: "写信" }).click();
  await page.waitForTimeout(350);
  await page.getByLabel("收件人").fill("team@studio.dev");
  await page.getByLabel("主题").fill("Smail v0.5.2 正式发布同步");
  const editor = page.locator("[contenteditable='true'], textarea[aria-label='正文']").first();
  if (await editor.isVisible()) {
    await editor.click();
    await page.keyboard.type(
      "各位好，\n\nv0.5.2 已完成全端安全与性能专项审计，现正式发布各平台安装包，欢迎升级体验并反馈建议。",
    );
  }
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${OUT}/02-compose.png`, fullPage: false });
});

test("截图：桌面分组设置界面", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 820 });
  await page.addInitScript(() => {
    window.localStorage.setItem("smail.onboarding.done", "true");
    window.localStorage.setItem(
      "smail.appearance.v1",
      JSON.stringify({ theme: "light", accent: "blue", glass: true }),
    );
  });
  await page.goto("/");
  await prepareCleanFonts(page);
  await page.locator(".message-item").first().waitFor({ timeout: 10_000 });
  await page.getByRole("button", { name: /账户与设置/ }).click();
  await page.waitForTimeout(450);
  await page.screenshot({ path: `${OUT}/05-settings.png`, fullPage: false });
});

test("截图：移动端主界面", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    window.localStorage.setItem("smail.onboarding.done", "true");
    window.localStorage.setItem(
      "smail.appearance.v1",
      JSON.stringify({ theme: "light", accent: "blue", glass: true }),
    );
  });
  await page.goto("/");
  await prepareCleanFonts(page);
  await page.locator(".message-item").first().waitFor({ timeout: 10_000 });
  await page.waitForTimeout(450);
  await page.screenshot({ path: `${OUT}/06-mobile.png`, fullPage: false });
});
