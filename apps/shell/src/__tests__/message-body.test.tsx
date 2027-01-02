/**
 * 邮件正文的渲染行为。
 *
 * 这一组用例固化的是「正文怎么显示」的三条约定：
 *
 * - **HTML 按 HTML 显示**（不是把源码打印出来）；
 * - **纯文本按纯文本显示**；
 * - **正文里的链接不让应用自己跳**——邮件内容不可信，
 *   让 webview 自己跳会把整个应用窗口换成那个网页。
 *
 * 渲染的 HTML 是**后端消毒过的**那份（`htmlSafe`），
 * 消毒本身在后端（`smail-core::html`），用例在那边。
 */
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { createBackend } from "../test/backend";
import { makeAccount, makeFolder, makeMessage } from "../test/fixtures";
import { ACCOUNT_EMAIL, renderApp, settle } from "../test/harness";
import type { MessageBody } from "../types";

vi.mock("@tauri-apps/api/core", async () => {
  const { invokeMock } = await import("../test/tauriState");
  return { invoke: invokeMock };
});

vi.mock("@tauri-apps/api/event", async () => {
  const { listenMock } = await import("../test/tauriState");
  return { listen: listenMock };
});

const openUrlMock = vi.fn(async (_url: string) => {});
vi.mock("@tauri-apps/plugin-opener", () => ({
  openUrl: (url: string) => openUrlMock(url),
}));

function backendWithBody(body: MessageBody) {
  return createBackend({
    accounts: [makeAccount({ id: "acc-1", email: ACCOUNT_EMAIL })],
    folders: [makeFolder({ id: "f1", name: "收件箱" })],
    messages: [
      makeMessage({
        id: "m1",
        accountId: "acc-1",
        folderId: "f1",
        uid: 101,
      }),
    ],
    messageBody: body,
  });
}

/** 打开文件夹并点开那封邮件。 */
async function openMail(backend: ReturnType<typeof createBackend>) {
  const { user, openFolder } = await renderApp(backend);
  await openFolder();
  await user.click(screen.getByRole("button", { name: /测试邮件/ }));
  await settle();
  return user;
}

/** jsdom 默认不自动把 iframe.srcDoc 解析到 contentDocument，测试辅助同步注入并触发 load。 */
function mountFrameDocument(): { frame: HTMLIFrameElement; doc: Document } {
  const frame = screen.getByTestId("message-html-frame") as HTMLIFrameElement;
  const srcDoc = frame.getAttribute("srcdoc") ?? "";
  const doc = frame.contentDocument!;
  doc.open();
  doc.write(srcDoc);
  doc.close();
  fireEvent.load(frame);
  return { frame, doc };
}

describe("邮件正文渲染", () => {
  it("后端给了 HTML 就在隔离沙箱 iframe 内按 HTML 显示（禁止脚本、带严格 CSP）", async () => {
    const backend = backendWithBody({
      messageId: "<m1@example.com>",
      textPlain: null,
      htmlSafe: "<p>正文里的<strong>重点</strong></p>",
      charset: "utf-8",
    });
    await openMail(backend);

    const { frame, doc } = mountFrameDocument();
    // 沙箱必须禁止脚本执行，叠加内部 CSP 双重隔离。
    expect(frame.getAttribute("sandbox")).toBe("allow-same-origin");
    expect(frame.getAttribute("srcdoc")).toContain("script-src 'none'");

    // 标签是真的元素，不是被转义的文本。
    const strong = doc.querySelector("strong");
    expect(strong).not.toBeNull();
    expect(strong?.textContent).toBe("重点");
    expect(strong?.closest("p")).not.toBeNull();
    expect(doc.body.textContent).not.toContain("<strong>");
  });

  it("只有纯文本时按纯文本显示", async () => {
    const backend = backendWithBody({
      messageId: "<m1@example.com>",
      textPlain: "一封纯文本邮件",
      htmlSafe: null,
      charset: "utf-8",
    });
    await openMail(backend);

    expect(screen.getByText("一封纯文本邮件")).toBeTruthy();
  });

  it("正文里的链接交给系统浏览器，应用自己不跳", async () => {
    const backend = backendWithBody({
      messageId: "<m1@example.com>",
      textPlain: null,
      htmlSafe: '<p>看看 <a href="https://example.com/x">这个链接</a></p>',
      charset: "utf-8",
    });
    await openMail(backend);
    const { doc } = mountFrameDocument();

    const link = doc.querySelector("a")!;
    const clickEvent = new MouseEvent("click", { bubbles: true, cancelable: true });
    link.dispatchEvent(clickEvent);
    await settle();

    expect(openUrlMock).toHaveBeenCalledWith("https://example.com/x");
    // 默认行为必须被阻止——不然 iframe/应用窗口会被那个网页顶掉。
    expect(clickEvent.defaultPrevented).toBe(true);
  });

  it("危险协议的链接不会被交给浏览器", async () => {
    const backend = backendWithBody({
      messageId: "<m1@example.com>",
      textPlain: null,
      // 后端消毒器本就不会放行这种链接；
      // 这里绕过后端，锁住前端这一层的兜底。
      htmlSafe: '<a href="javascript:alert(1)">点我</a>',
      charset: "utf-8",
    });
    await openMail(backend);
    const { doc } = mountFrameDocument();

    const link = doc.querySelector("a")!;
    const clickEvent = new MouseEvent("click", { bubbles: true, cancelable: true });
    link.dispatchEvent(clickEvent);
    await settle();

    expect(clickEvent.defaultPrevented).toBe(true);
    expect(openUrlMock).not.toHaveBeenCalled();
  });

  it("存在被拦截的远程图片时显示提示条，点击后以 allowRemoteImages=true 重新加载", async () => {
    const backend = backendWithBody({
      messageId: "<m1@example.com>",
      textPlain: null,
      htmlSafe: "<p>含图邮件正文</p>",
      charset: "utf-8",
      blockedRemoteImages: 3,
    });
    const user = await openMail(backend);

    expect(screen.getByTestId("remote-images-banner")).toHaveTextContent(
      "已拦截 3 张远程图片以保护隐私",
    );

    await user.click(screen.getByRole("button", { name: "显示远程图片" }));
    await settle();

    const openCalls = backend.callsTo("open_message");
    expect(openCalls.length).toBeGreaterThanOrEqual(2);
    expect(openCalls[openCalls.length - 1]!.args).toMatchObject({
      accountId: "acc-1",
      folderId: "f1",
      uid: 101,
      allowRemoteImages: true,
    });
  });

  it("默认开启自动加载远程图片；关闭后首次打开不再传入 allowRemoteImages=true", async () => {
    const backendOn = backendWithBody({
      messageId: "<m2@example.com>",
      textPlain: null,
      htmlSafe: "<p>自动显图</p>",
      charset: "utf-8",
      blockedRemoteImages: 0,
    });
    await openMail(backendOn);
    expect(backendOn.callsTo("open_message")[0]!.args).toMatchObject({
      allowRemoteImages: true,
    });

    cleanup();
    window.localStorage.setItem("smail.autoLoadRemoteImages", "false");
    const backendOff = backendWithBody({
      messageId: "<m3@example.com>",
      textPlain: null,
      htmlSafe: "<p>关闭自动显图</p>",
      charset: "utf-8",
      blockedRemoteImages: 2,
    });
    await openMail(backendOff);
    expect(backendOff.callsTo("open_message")[0]!.args).not.toHaveProperty(
      "allowRemoteImages",
    );
    window.localStorage.removeItem("smail.autoLoadRemoteImages");
  });
});
