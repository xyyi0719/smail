import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import NotificationsPanel from "../components/NotificationsPanel";
import SubscriptionsModal from "../components/SubscriptionsModal";
import ToastViewport from "../components/ToastViewport";
import TodoModal from "../components/TodoModal";
import {
  addSavedView,
  addScheduledSend,
  aggregateSubscriptions,
  buildReminderIcs,
  cancelScheduledSend,
  computeSnoozeTimestamp,
  describeSendProtection,
  evaluateNotificationDecision,
  filterMessagesBySavedView,
  groupTodosByTimeBucket,
  isEffectiveReplyForWaiting,
  loadScheduledSends,
  rescheduleSend,
  DEFAULT_NOTIFICATION_SETTINGS,
} from "../efficiency";
import { expandGroupRecipients, upsertContact } from "../todoAndContacts";
import { makeAccount, makeMessage } from "../test/fixtures";
import { FLAG_SEEN } from "../types";

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
});

describe("第3类验收：效率管理 8 大核心能力（#19 #22 #27 #32 #33 #34 #35 #18）", () => {
  it("#19 & #27：待办按已逾期/今天/接下来/等待回复分组，自动回复不结束跟进，支持导出提醒事项 .ics", () => {
    const now = new Date("2026-12-31T10:00:00Z");
    const todos = [
      {
        id: "t1",
        messageId: "m1",
        accountId: "a1",
        folderId: "f1",
        uid: 1,
        title: "合同审阅",
        sender: "legal@corp.com",
        done: false,
        createdAt: 1,
        dueAt: new Date("2026-12-29T09:00:00Z").getTime(),
      },
      {
        id: "t2",
        messageId: "m2",
        accountId: "a1",
        folderId: "f1",
        uid: 2,
        title: "等待客户报价确认",
        sender: "client@corp.com",
        done: false,
        createdAt: 2,
        kind: "waiting_reply" as const,
      },
    ];

    const grouped = groupTodosByTimeBucket(todos, now);
    expect(grouped.overdue.length).toBe(1);
    expect(grouped.waitingReply.length).toBe(1);

    // 自动回复不算有效回复，真实回复才结束等待
    expect(isEffectiveReplyForWaiting("Automatic reply: Out of Office")).toBe(false);
    expect(isEffectiveReplyForWaiting("Re: 报价方案已确认")).toBe(true);

    // 生成 Apple 提醒事项标准 VTODO .ics
    const ics = buildReminderIcs(todos[0]!);
    expect(ics).toContain("BEGIN:VTODO");
    expect(ics).toContain("SUMMARY:合同审阅");

    render(
      <TodoModal
        open
        onOpenChange={() => {}}
        todos={todos}
        onToggleDone={() => {}}
        onRemove={() => {}}
        onJumpToMessage={() => {}}
      />,
    );
    expect(screen.getByText("已逾期（1）")).toBeInTheDocument();
    expect(screen.getByText("等待回复（1）")).toBeInTheDocument();
  });

  it("#22：动态搜索视图支持滚动相对时间、未读与附件组合筛选", () => {
    const now = Date.now();
    const recentUnreadWithAtt = makeMessage({
      id: "m1",
      uid: 1,
      accountId: "work",
      subject: "季度报表",
      flags: 0,
      hasAttachment: true,
      dateSent: now - 2 * 86_400_000,
    });
    const oldRead = makeMessage({
      id: "m2",
      uid: 2,
      accountId: "work",
      subject: "旧季度报表",
      flags: FLAG_SEEN,
      hasAttachment: true,
      dateSent: now - 20 * 86_400_000,
    });

    const views = addSavedView({
      name: "近 7 天未读附件",
      accountId: "work",
      withinDays: 7,
      unreadOnly: true,
      hasAttachment: true,
    });
    const matched = filterMessagesBySavedView(
      views[0]!,
      [recentUnreadWithAtt, oldRead],
      now,
    );
    expect(matched.map((m) => m.id)).toEqual(["m1"]);
  });

  it("#32：通讯录分组展开严格按邮箱去重，同名不同地址不合并", () => {
    upsertContact({ name: "张三", email: "zhangsan@work.com", group: "项目组" });
    upsertContact({ name: "张三", email: "zhangsan@personal.com", group: "项目组" });
    const contacts = upsertContact({ name: "李四", email: "lisi@work.com", group: "项目组" });

    const expanded = expandGroupRecipients(
      "项目组",
      ["ZHANGSAN@work.com"],
      contacts,
    );
    expect(expanded.length).toBe(3);
    expect(expanded.map((e) => e.toLowerCase())).toContain("zhangsan@personal.com");
    expect(expanded.map((e) => e.toLowerCase())).toContain("lisi@work.com");
  });

  it("#33：订阅管理聚合来源，静音仅改提醒且退订不自动访问正文链接", () => {
    const msgs = [
      makeMessage({
        id: "s1",
        uid: 1,
        accountId: "a1",
        from: [{ name: "科技周刊", email: "weekly@news.io" }],
        subject: "第 42 期科技简报 Weekly Digest",
        dateSent: Date.now() - 86_400_000,
      }),
      makeMessage({
        id: "s2",
        uid: 2,
        accountId: "a1",
        from: [{ name: "商城订单", email: "order@news.io" }],
        subject: "您的订单 #1001 发票",
        dateSent: Date.now() - 86_400_000,
      }),
    ];

    const groups = aggregateSubscriptions(msgs);
    expect(groups.length).toBe(1);
    expect(groups[0]!.senderEmail).toBe("weekly@news.io");

    render(
      <>
        <SubscriptionsModal open onOpenChange={() => {}} messages={msgs} />
        <ToastViewport />
      </>,
    );
    fireEvent.click(screen.getByText("静音提醒"));
    expect(screen.getByTestId("subscriptions-notice")).toHaveTextContent("仅停止本机提醒");
    fireEvent.click(screen.getByText("退订"));
    expect(screen.getByTestId("subscriptions-notice")).toHaveTextContent("不会自动访问正文未知链接");
  });

  it("#34 & #35：定时发送支持改期、取消与错过时间防乱发，发送保护语义清晰区分", () => {
    const past = Date.now() - 600_000;
    const list = addScheduledSend({
      accountId: "a1",
      accountEmail: "me@example.com",
      to: ["to@example.com"],
      cc: [],
      bcc: [],
      subject: "明早发",
      bodyText: "正文",
      scheduledAt: past,
    });
    // 错过时间重启读出标为 missed，不自动批量发出
    const reloaded = loadScheduledSends();
    expect(reloaded[0]!.status).toBe("missed");

    // 改期后恢复 scheduled
    const future = computeSnoozeTimestamp("tomorrow");
    const rescheduled = rescheduleSend(list[0]!.id, future);
    expect(rescheduled[0]!.status).toBe("scheduled");

    // 取消后移出队列
    expect(cancelScheduledSend(list[0]!.id)).toEqual([]);

    // #35 四类发送保护文案区分明确
    expect(describeSendProtection("delayed_cancel").title).toContain("未提交服务器");
    expect(describeSendProtection("delivered_cannot_recall").title).toContain("不可撤回");
    expect(describeSendProtection("uncertain").title).toContain("不会自动重发");
  });

  it("#18：按账号通知、VIP 与跨夜勿扰精准判定，样信预览即时反馈", async () => {
    const work = makeAccount({ id: "work", email: "work@corp.com" });
    const personal = makeAccount({ id: "personal", email: "me@163.com" });

    const cfg = {
      ...DEFAULT_NOTIFICATION_SETTINGS,
      perAccount: {
        work: { mode: "vip_only" as const, badge: "important_unread" as const },
        personal: { mode: "muted" as const, badge: "off" as const },
      },
      vipSenders: ["boss@corp.com"],
      dndEnabled: true,
      dndStartHour: 22,
      dndEndHour: 8,
      dndAllowVip: true,
    };

    // 个人号关闭提醒
    expect(
      evaluateNotificationDecision(cfg, {
        accountId: "personal",
        senderEmail: "friend@qq.com",
        hour: 10,
      }).notify,
    ).toBe(false);
    // 工作号非 VIP 静音
    expect(
      evaluateNotificationDecision(cfg, {
        accountId: "work",
        senderEmail: "other@corp.com",
        hour: 10,
      }).notify,
    ).toBe(false);
    // 跨夜 23:00 勿扰但放行 VIP
    expect(
      evaluateNotificationDecision(cfg, {
        accountId: "work",
        senderEmail: "boss@corp.com",
        hour: 23,
      }).notify,
    ).toBe(true);

    render(<NotificationsPanel accounts={[work, personal]} />);
    fireEvent.click(screen.getByTestId("dnd-toggle-switch"));
    expect(screen.getByTestId("notify-sim-result")).toHaveTextContent("不提醒");
    await waitFor(() => {
      expect(screen.getByTestId("notification-permission-status")).not.toHaveTextContent(
        "检测中",
      );
    });
  });
});
