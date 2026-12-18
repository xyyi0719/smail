import { test, expect } from "./harness";
import type { TauriDaemonConfig } from "./daemon";
import { makeAccount, makeFolders, makeMessageBody, makeMessages } from "./fixtures";

/**
 * 这套用例专用的数据：三个文件夹（弹层里能挑）、一封已读一封未读
 * （「筛选」有东西可筛）、主题里有「周报」（搜索有东西可搜）。
 */
const FOLDERS = [
  ...makeFolders(),
  {
    id: "f-sent",
    name: "已发送",
    rawName: "Sent",
    delimiter: "/",
    uidvalidity: 1,
    lastUid: 1,
    lastSyncAt: 1_700_000_000,
  },
  {
    id: "f-trash",
    name: "已删除",
    rawName: "Trash",
    delimiter: "/",
    uidvalidity: 1,
    lastUid: 1,
    lastSyncAt: 1_700_000_000,
  },
];
const MESSAGES = makeMessages().map((message, index) => ({
  ...message,
  // 第一封（uid 101）已读，第二封未读。
  flags: index === 0 ? 1 : 0,
}));

/**
 * 移动端（390 宽）界面契约。
 *
 * 2026-12-18 按用户给的 4 张参考图重做后更新：固化的不再只是「列表/正文
 * 切换」，而是新设计的结构——大标题头、三行式列表、详情页圆钮头、底部 dock
 * （首页/设置）、全屏搜索页、邮箱/文件夹弹层。
 *
 * 这些都是「看起来对、用起来坏」的高发区：某次改桌面布局顺手把窄屏的
 * 切换属性删了，桌面全绿但手机变成两栏挤在一起。
 */
test.describe("移动端", () => {
  test.use({ viewport: { width: 390, height: 844 } });
  test.use({
    config: {
      accounts: [makeAccount()],
      folders: FOLDERS,
      messages: MESSAGES,
      body: makeMessageBody(),
    } satisfies Partial<TauriDaemonConfig>,
  });

  /** 当前页面上不足 40px 的可见控件。 */
  const tooSmallTargets = (page: import("@playwright/test").Page) =>
    page.evaluate(() => {
      const out: string[] = [];
      document.querySelectorAll("button, a, input").forEach((el) => {
        const box = el.getBoundingClientRect();
        if (box.width === 0 || box.height === 0) return;
        if (box.height < 40) {
          out.push(`${el.getAttribute("aria-label") ?? el.textContent?.trim() ?? el.tagName}:${Math.round(box.height)}`);
        }
      });
      return out;
    });

  test("列表页：大标题头、底部 dock、写信圆钮在场，无横向溢出", async ({ page, app }) => {
    await app.openFolder();

    // 桌面侧栏与顶栏在窄屏不渲染（不是隐藏，是不渲染——避免 DOM 里两套「写邮件」）。
    await expect(page.locator(".sidebar")).toHaveCount(0);
    await expect(page.locator(".topbar")).toBeHidden();

    // 新头部：大标题 + 搜索钮 + 文件夹胶囊 + 筛选
    await expect(page.locator(".mob-title")).toHaveText("邮件");
    await expect(page.getByRole("button", { name: "搜索邮件" })).toBeVisible();
    await expect(page.locator(".mob-mailbox")).toBeVisible();
    await expect(page.locator(".mob-filter")).toBeVisible();

    // 底部 dock 只有「首页 / 设置」两项 + 右下角写信圆钮
    await expect(page.locator(".tabbar-item")).toHaveCount(2);
    await expect(page.locator(".tabbar")).toContainText("首页");
    await expect(page.locator(".tabbar")).toContainText("设置");
    await expect(page.locator(".fab")).toBeVisible();

    // 列表有行，且此刻**不该**看到正文区（整页切换，不是并排）。
    expect(await page.locator(".message-row").count()).toBeGreaterThan(0);
    await expect(page.locator(".reader-pane")).toBeHidden();

    // 三行式：每行都有头像、名字、主题、摘要
    const row = page.locator(".message-row").first();
    await expect(row.locator(".row-avatar")).toBeVisible();
    await expect(row.locator(".row-from")).toBeVisible();
    await expect(row.locator(".row-subject")).toBeVisible();
    await expect(row.locator(".row-snippet")).toBeVisible();

    // 横向不溢出：窄屏最常见的破相。
    const overflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth);
  });

  test("点邮件 → 整页切到正文；返回 → 回到列表", async ({ page, app }) => {
    await app.openFolder();
    await page.getByTestId("message-item").first().click();

    // 正文出现、列表消失、dock 与写信钮收起（读信是另一屏）。
    await expect(page.locator(".reader-subject")).toBeVisible();
    await expect(page.locator(".list")).toBeHidden();
    await expect(page.locator(".tabbar")).toBeHidden();
    await expect(page.locator(".fab")).toBeHidden();

    // 详情页头部：圆钮返回 / 更多；底部：回复 / 回复全部 / 转发
    await expect(page.locator(".mob-detail-top")).toBeVisible();
    await expect(page.locator(".reader-sender")).toBeVisible();
    await expect(page.locator(".mob-actionbar")).toContainText("回复");
    await expect(page.locator(".mob-actionbar")).toContainText("转发");

    await page.locator(".mob-detail-top").getByRole("button", { name: "返回列表" }).click();

    await expect(page.locator(".message-row").first()).toBeVisible();
    await expect(page.locator(".reader-pane")).toBeHidden();
    await expect(page.locator(".tabbar")).toBeVisible();
  });

  test("详情页「更多」菜单里有标记已读，且只有这一份入口", async ({ page, app }) => {
    await app.openFolder();
    await page.getByTestId("message-item").first().click();

    // 收进「更多」之前界面上不该有第二个同名按钮。
    await expect(page.getByRole("button", { name: "标记为已读" })).toHaveCount(0);
    await page.getByRole("button", { name: "更多操作" }).click();
    await expect(page.getByRole("menuitem", { name: "标记为已读" })).toHaveCount(1);
  });

  test("「文件夹胶囊」弹出邮箱/文件夹弹层，选中后关闭", async ({ page, app }) => {
    await app.openFolder();
    await page.locator(".mob-mailbox").click();
    await expect(page.getByTestId("mailbox-sheet")).toBeVisible();
    // 弹层里列出全部文件夹
    const items = page.locator(".mob-sheet-item");
    expect(await items.count()).toBeGreaterThan(1);
    await items.nth(1).click();
    await expect(page.getByTestId("mailbox-sheet")).toHaveCount(0);
  });

  test("搜索：整页搜索框 → 命中 → 点开邮件", async ({ page, app }) => {
    await app.openFolder();
    await page.getByRole("button", { name: "搜索邮件" }).click();

    // 搜索页接管整屏：列表与 dock 都收起。
    await expect(page.getByTestId("mobile-search")).toBeVisible();
    await expect(page.locator(".workspace")).toBeHidden();
    await expect(page.locator(".tabbar")).toBeHidden();

    await page.getByRole("searchbox").fill("周报");
    // 搜索有 300ms 防抖，等命中项出现。
    const firstHit = page.getByTestId("search-result").first();
    await expect(firstHit).toBeVisible({ timeout: 5000 });
    await firstHit.click();

    // 点命中后回到邮件流并打开那封邮件。
    await expect(page.getByTestId("mobile-search")).toHaveCount(0);
    await expect(page.locator(".reader-subject")).toBeVisible();
  });

  test("搜索页「取消」回到列表", async ({ page, app }) => {
    await app.openFolder();
    await page.getByRole("button", { name: "搜索邮件" }).click();
    await page.getByRole("button", { name: "取消搜索" }).click();
    await expect(page.getByTestId("mobile-search")).toHaveCount(0);
    await expect(page.locator(".message-row").first()).toBeVisible();
  });

  test("「筛选」只看未读，再点取消", async ({ page, app }) => {
    await app.openFolder();
    const all = await page.locator(".message-row").count();
    await page.locator(".mob-filter").click();
    await expect(page.locator(".mob-filter")).toHaveAttribute("aria-pressed", "true");
    const unread = await page.locator(".message-row").count();
    expect(unread).toBeLessThan(all);
    // 剩下的行都该是未读。
    expect(await page.locator(".message-row[data-unread]").count()).toBe(unread);

    await page.locator(".mob-filter").click();
    await expect(page.locator(".message-row")).toHaveCount(all);
  });

  test("触控目标不小于 40px（列表 / 详情 / 搜索三屏）", async ({ page, app }) => {
    await app.openFolder();
    const list = await tooSmallTargets(page);
    expect(list, `列表页这些控件不足 40px：${list.join(", ")}`).toEqual([]);

    await page.getByTestId("message-item").first().click();
    await expect(page.locator(".reader-subject")).toBeVisible();
    const detail = await tooSmallTargets(page);
    expect(detail, `详情页这些控件不足 40px：${detail.join(", ")}`).toEqual([]);

    await page.locator(".mob-detail-top").getByRole("button", { name: "返回列表" }).click();
    await page.getByRole("button", { name: "搜索邮件" }).click();
    await expect(page.getByTestId("mobile-search")).toBeVisible();
    const search = await tooSmallTargets(page);
    expect(search, `搜索页这些控件不足 40px：${search.join(", ")}`).toEqual([]);
  });
});
