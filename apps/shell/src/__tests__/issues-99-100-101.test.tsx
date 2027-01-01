import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import HomeBriefingModal from "../components/HomeBriefingModal";
import MessageList from "../components/MessageList";
import TodoModal from "../components/TodoModal";
import {
  GARBLED_SUBJECT_PLACEHOLDER,
  hasGarbledReplacement,
  sanitizeDisplaySender,
  sanitizeDisplaySubject,
  sanitizeSenderShortName,
} from "../headerSanitizer";
import { classifyMessage, evaluateReplyNeed } from "../mailClassifier";
import { makeAccount, makeMessage } from "../test/fixtures";
import { FLAG_ANSWERED, FLAG_SEEN } from "../types";

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
});

describe("Issues #99 #100 #101：乱码防护、分类/待回复准确性与简报首屏重构", () => {
  it("#101：乱码检测、占位与发件人回退邮箱，且列表/待办/简报均可安全展示并直达原信", () => {
    expect(hasGarbledReplacement("正常中文标题 Hello")).toBe(false);
    expect(hasGarbledReplacement("\uFFFD\uFFFD")).toBe(true);
    expect(sanitizeDisplaySubject("正常主题")).toBe("正常主题");
    expect(sanitizeDisplaySubject("\uFFFD\uFFFD\uFFFD\uFFFD")).toBe(GARBLED_SUBJECT_PLACEHOLDER);
    expect(sanitizeDisplaySender("\uFFFD\uFFFD\uFFFD", "hr@corp.com")).toBe("hr@corp.com");
    expect(sanitizeDisplaySender("张三", "hr@corp.com")).toBe("张三");
    expect(
      sanitizeSenderShortName({ name: "\uFFFD\uFFFD", email: "sales@vendor.com" }),
    ).toBe("sales@vendor.com");

    const onOpen = vi.fn();
    const garbledMsg = makeMessage({
      id: "m-garbled",
      uid: 42,
      subject: "\uFFFD\uFFFD\uFFFD\uFFFD确认报价",
      snippet: "请周五前确认报价",
      from: [{ name: "\uFFFD\uFFFD\uFFFD", email: "client@corp.com" }],
      flags: 0,
    });

    render(
      <HomeBriefingModal
        open
        onOpenChange={() => {}}
        accountId="acc-1"
        accountEmail="me@example.com"
        messages={[garbledMsg]}
        onOpenMessage={onOpen}
        onAddTodo={() => {}}
      />,
    );

    const placeholderBtn = screen.getByText(GARBLED_SUBJECT_PLACEHOLDER);
    expect(placeholderBtn).toBeInTheDocument();
    expect(screen.getByText(/client@corp\.com/)).toBeInTheDocument();
    fireEvent.click(placeholderBtn);
    expect(onOpen).toHaveBeenCalledWith(garbledMsg);

    cleanup();

    render(
      <MessageList
        ordered={[garbledMsg]}
        selectedUid={null}
        onSelect={() => {}}
        onToggleStar={() => {}}
      />,
    );
    expect(screen.getByText(GARBLED_SUBJECT_PLACEHOLDER)).toBeInTheDocument();
    expect(screen.getByText("client@corp.com")).toBeInTheDocument();

    cleanup();

    render(
      <TodoModal
        open
        onOpenChange={() => {}}
        todos={[
          {
            id: "t-garbled",
            messageId: garbledMsg.id,
            accountId: garbledMsg.accountId,
            folderId: garbledMsg.folderId,
            uid: garbledMsg.uid,
            title: "\uFFFD\uFFFD\uFFFD\uFFFD",
            sender: "\uFFFD\uFFFD\uFFFD",
            done: false,
            createdAt: Date.now(),
          },
        ]}
        onToggleDone={() => {}}
        onRemove={() => {}}
        onJumpToMessage={() => {}}
      />,
    );
    expect(screen.getByText(GARBLED_SUBJECT_PLACEHOLDER)).toBeInTheDocument();
    expect(screen.getByText(/发件人编码异常/)).toBeInTheDocument();
  });

  it("#100：广告/营销不误归往来，未知商业发件人归未分类，待回复区分已读请求与纯抄送", () => {
    const ad1 = makeMessage({
      id: "ad1",
      from: [{ name: "活动中心", email: "event@brand.com" }],
      subject: "[AD] 春季新品发布活动邀请",
      snippet: "立即报名享专属邀请福利",
    });
    const ad2 = makeMessage({
      id: "ad2",
      from: [{ name: "Market", email: "marketing@saas.io" }],
      subject: "【广告】Q2 推广方案",
      snippet: "欢迎了解最新产品",
    });
    const ad3 = makeMessage({
      id: "ad3",
      from: [{ name: "Deals", email: "promo@shop.com" }],
      subject: "(AD) 领券中心更新",
      snippet: "限量开放",
    });
    const news = makeMessage({
      id: "news",
      from: [{ name: "Digest", email: "newsletter@tech.io" }],
      subject: "本周工程精选",
      snippet: "阅读更多文章",
    });
    const vagueBiz = makeMessage({
      id: "biz",
      from: [{ name: "Corp", email: "desk@unknown-vendor.io" }],
      subject: "Platform status note",
      snippet: "General information update",
    });

    expect(classifyMessage(ad1).category).toBe("promotion");
    expect(classifyMessage(ad2).category).toBe("promotion");
    expect(classifyMessage(ad3).category).toBe("promotion");
    expect(classifyMessage(news).category).toBe("subscription");
    expect(classifyMessage(vagueBiz).category).toBe("uncategorized");

    // 广告与订阅绝不进入待回复
    expect(evaluateReplyNeed(ad1, classifyMessage(ad1)).level).toBe("none");
    expect(evaluateReplyNeed(news, classifyMessage(news)).level).toBe("none");

    // 已读但含明确请求/截止时间的往来邮件仍判定为 actionable
    const readWithAsk = makeMessage({
      id: "read-ask",
      from: [{ name: "Alice", email: "alice@partner.com" }],
      to: [{ name: "Me", email: "me@example.com" }],
      subject: "Re: 合同条款确认",
      snippet: "请在周五前回复确认最终报价？",
      flags: FLAG_SEEN,
    });
    expect(
      evaluateReplyNeed(readWithAsk, classifyMessage(readWithAsk), {
        accountEmail: "me@example.com",
      }).level,
    ).toBe("actionable");

    // 纯抄送无请求 -> none；纯抄送有请求 -> uncertain
    const ccFyi = makeMessage({
      id: "cc-fyi",
      from: [{ name: "Bob", email: "bob@example.com" }],
      to: [{ name: "Owner", email: "owner@example.com" }],
      cc: [{ name: "Me", email: "me@example.com" }],
      subject: "Re: 进度同步",
      snippet: "已更新文档，大家知悉。",
      flags: 0,
    });
    expect(
      evaluateReplyNeed(ccFyi, classifyMessage(ccFyi, { accountEmail: "me@example.com" }), {
        accountEmail: "me@example.com",
      }).level,
    ).toBe("none");

    const ccAsk = makeMessage({
      id: "cc-ask",
      from: [{ name: "Bob", email: "bob@example.com" }],
      to: [{ name: "Owner", email: "owner@example.com" }],
      cc: [{ name: "Me", email: "me@example.com" }],
      subject: "Re: 预算评审",
      snippet: "请问这块排期是否合理？",
      flags: 0,
    });
    expect(
      evaluateReplyNeed(ccAsk, classifyMessage(ccAsk, { accountEmail: "me@example.com" }), {
        accountEmail: "me@example.com",
      }).level,
    ).toBe("uncertain");

    // 已标记回复 -> none
    const answered = makeMessage({
      id: "answered",
      from: [{ name: "Alice", email: "alice@partner.com" }],
      subject: "请确认时间？",
      flags: FLAG_SEEN | FLAG_ANSWERED,
    });
    expect(evaluateReplyNeed(answered, classifyMessage(answered)).level).toBe("none");
  });

  it("#100 & #99：8 封待回复首屏显示 5 封但徽章显示真实总数 8 且可展开其余 3 封；重要提醒不截断；单组占满全宽并收起空分组", () => {
    const now = Date.now();
    const replyMsgs = Array.from({ length: 8 }, (_, idx) =>
      makeMessage({
        id: `r-${idx + 1}`,
        uid: idx + 1,
        subject: `待回复事项 ${idx + 1}：请确认报价`,
        from: [{ name: `客户${idx + 1}`, email: `c${idx + 1}@corp.com` }],
        dateSent: now - idx * 60_000,
        flags: 0,
      }),
    );

    render(
      <HomeBriefingModal
        open
        onOpenChange={() => {}}
        accountId="acc-1"
        accountEmail="me@example.com"
        messages={replyMsgs}
        onOpenMessage={() => {}}
        onAddTodo={() => {}}
      />,
    );

    // 真实总数显示为 8，首屏只预览 5 封
    expect(screen.getByTestId("briefing-count-reply")).toHaveTextContent("8");
    const replyCard = screen.getByTestId("briefing-group-reply");
    expect(within(replyCard).getAllByText("转待办")).toHaveLength(5);

    // 只有一组有内容时，栅格占满 100% 宽度，空分组收成极简单行
    expect(screen.getByTestId("briefing-focus-grid").className).toContain(
      "briefing-focus-grid-single",
    );
    expect(screen.getByTestId("briefing-empty-due")).toHaveTextContent("今天到期 · 0 · 暂无");
    expect(screen.getByTestId("briefing-empty-important")).toHaveTextContent(
      "重要提醒 · 0 · 暂无",
    );

    // 展开其余 3 封后显示全部 8 封
    fireEvent.click(screen.getByTestId("briefing-expand-reply"));
    expect(within(replyCard).getAllByText("转待办")).toHaveLength(8);
    expect(screen.getByTestId("briefing-expand-reply")).toHaveTextContent("收起");

    cleanup();

    // 重要提醒 7 封：不截断总数
    const importantMsgs = Array.from({ length: 7 }, (_, idx) =>
      makeMessage({
        id: `imp-${idx + 1}`,
        uid: 100 + idx,
        subject: `您的订单 #${idx + 1} 已付款成功`,
        from: [{ name: "Mall", email: "order@mall.com" }],
        dateSent: now - idx * 60_000,
        flags: 0,
      }),
    );
    render(
      <HomeBriefingModal
        open
        onOpenChange={() => {}}
        accountId="acc-1"
        messages={importantMsgs}
        onOpenMessage={() => {}}
        onAddTodo={() => {}}
      />,
    );
    expect(screen.getByTestId("briefing-count-important")).toHaveTextContent("7");
    fireEvent.click(screen.getByTestId("briefing-expand-important"));
    expect(
      within(screen.getByTestId("briefing-group-important")).getAllByText("转待办"),
    ).toHaveLength(7);
  });

  it("#99 & #100：智能分类独立页签、零计数胶囊折叠、手动纠错即时联动刷新重点与计数", () => {
    const onMarkRead = vi.fn();
    const acc1 = makeAccount({ id: "acc-1", email: "work@corp.com" });
    const acc2 = makeAccount({ id: "acc-2", email: "life@163.com" });
    const msgs = [
      makeMessage({
        id: "m-fix",
        accountId: "acc-1",
        uid: 1,
        subject: "请确认本周评审时间？",
        from: [{ name: "Colleague", email: "col@corp.com" }],
        flags: 0,
        dateSent: Date.now(),
      }),
      makeMessage({
        id: "m-acc2",
        accountId: "acc-2",
        uid: 2,
        subject: "您的发票已开具",
        from: [{ name: "Store", email: "billing@shop.com" }],
        flags: 0,
        dateSent: Date.now() - 86_400_000 * 10,
      }),
    ];

    render(
      <HomeBriefingModal
        open
        onOpenChange={() => {}}
        accountId="acc-1"
        accountEmail="work@corp.com"
        accounts={[acc1, acc2]}
        messages={msgs}
        onOpenMessage={() => {}}
        onAddTodo={() => {}}
        onMarkMessagesRead={onMarkRead}
      />,
    );

    // 默认当前邮箱范围：只有 1 封待回复
    expect(screen.getByTestId("briefing-summary-banner")).toHaveTextContent("1 封待回复");

    // 切到全部邮箱范围：同时看到重要提醒 1 条
    fireEvent.click(screen.getByTestId("briefing-scope-all"));
    expect(screen.getByTestId("briefing-count-important")).toHaveTextContent("1");

    // 切到「今日」范围：10 天前的发票被过滤
    fireEvent.click(screen.getByTestId("briefing-range-today"));
    expect(screen.queryByTestId("briefing-group-important")).toBeNull();

    // 切到「智能分类」页签，零计数分类默认隐藏，可按需展开
    fireEvent.click(screen.getByTestId("briefing-tab-classify"));
    expect(screen.queryByTestId("briefing-cat-promotion")).toBeNull();
    fireEvent.click(screen.getByTestId("briefing-toggle-zero-cats"));
    expect(screen.getByTestId("briefing-cat-promotion")).toBeInTheDocument();

    // 手动纠错把 m-fix 改为「推广」，回到「今日重点」后待回复即时清零
    const select = screen.getByLabelText("修改分类 请确认本周评审时间？");
    fireEvent.change(select, { target: { value: "promotion" } });
    fireEvent.click(screen.getByTestId("briefing-tab-focus"));
    expect(screen.getByTestId("briefing-empty-focus")).toBeInTheDocument();
  });

  it("#99：无邮件时展示安静空态", () => {
    render(
      <HomeBriefingModal
        open
        onOpenChange={() => {}}
        accountId="acc-1"
        messages={[]}
        onOpenMessage={() => {}}
        onAddTodo={() => {}}
      />,
    );
    expect(screen.getByTestId("briefing-empty-all")).toBeInTheDocument();
  });
});
