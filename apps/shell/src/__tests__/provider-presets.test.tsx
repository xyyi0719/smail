import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import AddAccountModal from "../components/AddAccountModal";
import { PROVIDER_PRESETS } from "../types";

/**
 * 服务商预设的预填行为（添加账户的两步弹层：先选服务商，再填表单）。
 *
 * ## 为什么这组测试重要
 *
 * `PROVIDER_PRESETS` 是 `smail-core::model::ProviderKind::presets()` 的**镜像**
 * （权威在 Rust 侧，那边有 `provider_preset_tests`）。两份值不一致的表现是
 * 「界面上填的和实际连的不一样」——最难查的一类 bug。这里逐家比对。
 */

function renderModal() {
  const user = userEvent.setup();
  render(
    <AddAccountModal open onOpenChange={() => {}} onCreated={() => {}} onError={() => {}} />,
  );
  return user;
}

/** 在画廊里点某个服务商（无障碍名就是服务商名）。 */
async function pick(user: ReturnType<typeof userEvent.setup>, label: string) {
  await user.click(screen.getByRole("button", { name: label }));
}

/** 回到画廊。 */
async function back(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "返回" }));
}

/** 展开「高级设置」（有预设的服务商默认收起）。 */
async function expand(user: ReturnType<typeof userEvent.setup>) {
  const toggle = screen.getByRole("button", { name: "高级设置" });
  if (toggle.getAttribute("aria-expanded") !== "true") {
    await user.click(toggle);
  }
}

/** 从界面上读当前的服务器表单值。 */
function readForm() {
  const value = (label: RegExp) =>
    (screen.getByLabelText(label) as HTMLInputElement | HTMLSelectElement).value;
  return {
    imapHost: value(/IMAP 服务器/),
    imapPort: value(/IMAP 端口/),
    smtpHost: value(/SMTP 服务器/),
    smtpPort: value(/SMTP 端口/),
  };
}

describe("服务商预设", () => {
  it("选服务商后自动填上实测过的服务器参数", async () => {
    const user = renderModal();

    await pick(user, "QQ 邮箱");
    await expand(user);
    expect(readForm()).toEqual({
      imapHost: "imap.qq.com",
      imapPort: "993",
      smtpHost: "smtp.qq.com",
      smtpPort: "465",
    });

    await back(user);
    await pick(user, "163 邮箱");
    await expand(user);
    expect(readForm()).toEqual({
      imapHost: "imap.163.com",
      imapPort: "993",
      smtpHost: "smtp.163.com",
      smtpPort: "465",
    });
  });

  it("前端镜像与 Rust 侧的预设置一致", () => {
    // 这些值两边必须一模一样。Rust 侧见 crates/smail-core/src/model.rs
    // 的 provider_preset_tests；任何一边改了没同步，这两组断言会有一个红。
    expect(PROVIDER_PRESETS.netease_163).toMatchObject({
      imapHost: "imap.163.com",
      imapPort: 993,
      smtpHost: "smtp.163.com",
      smtpPort: 465,
    });
    expect(PROVIDER_PRESETS.tencent).toMatchObject({
      imapHost: "imap.qq.com",
      smtpHost: "smtp.qq.com",
    });
    expect(PROVIDER_PRESETS.wo).toMatchObject({
      imapHost: "imap.wo.cn",
      smtpHost: "smtp.wo.cn",
    });
    expect(PROVIDER_PRESETS.netease_enterprise).toMatchObject({
      imapHost: "imap.qiye.163.com",
      smtpHost: "smtp.qiye.163.com",
    });
    expect(PROVIDER_PRESETS.google).toMatchObject({
      imapHost: "imap.gmail.com",
      imapPort: 993,
      smtpHost: "smtp.gmail.com",
      smtpPort: 465,
    });
  });

  it("有预设的服务商：服务器参数默认收起，展开后是预设值", async () => {
    const user = renderModal();

    await pick(user, "163 邮箱");
    // 大部分人只需要「邮箱 + 授权码」——服务器参数不该一上来就占满表单。
    expect(screen.queryByLabelText(/IMAP 服务器/)).toBeNull();

    await expand(user);
    expect(readForm().imapHost).toBe("imap.163.com");
  });

  it("没实测过的服务商：不预填，并自动展开高级设置", async () => {
    const user = renderModal();

    await pick(user, "126 邮箱");
    // 没有预设 ⇒ 必须手填 ⇒ 高级设置直接展开。
    expect(screen.getByRole("button", { name: "高级设置" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    expect(readForm().imapHost).toBe("");
    // 而且 126 确实不在预设表里。
    expect(PROVIDER_PRESETS.netease_126).toBeUndefined();
  });

  it("填邮箱自动带出用户名与显示名", async () => {
    const user = renderModal();

    await pick(user, "QQ 邮箱");
    await user.type(screen.getByLabelText("邮箱"), "zhangsan@qq.com");
    await expand(user);
    expect(screen.getByLabelText(/用户名/)).toHaveValue("zhangsan@qq.com");
    expect(screen.getByLabelText(/显示名/)).toHaveValue("zhangsan");
  });
});
