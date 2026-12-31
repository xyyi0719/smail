// @ts-expect-error Vitest Node 环境内置模块，项目未安装 @types/node
import { readFileSync } from "node:fs";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import OnboardingGuide, {
  isOnboardingCompleted,
  markOnboardingCompleted,
} from "../components/OnboardingGuide";

const MANUAL_HTML = readFileSync("../../docs/guide/index.html", "utf8");

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
});

describe("第5类验收：首次使用分步引导与中文使用手册站点（#12 #13）", () => {
  it("#12：4 步引导支持按步骤推进、切换邮箱授权码教程并在完成后记住状态", () => {
    const onOpenChange = (open: boolean) => {
      if (!open) markOnboardingCompleted(true);
    };

    render(
      <OnboardingGuide
        open
        onOpenChange={onOpenChange}
        hasAccounts={false}
        onOpenAddAccount={() => {}}
        onTriggerSync={() => {}}
        onOpenCompose={() => {}}
      />,
    );

    expect(screen.getByText(/第 1 步，共 4 步/)).toBeInTheDocument();
    expect(screen.getByTestId("onboarding-step-1")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("onboarding-next-btn"));
    expect(screen.getByText(/第 2 步，共 4 步/)).toBeInTheDocument();
    fireEvent.click(screen.getByText("163 邮箱"));
    expect(screen.getByText(/mail\.163\.com/)).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("onboarding-next-btn"));
    expect(screen.getByText(/第 3 步，共 4 步/)).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("onboarding-next-btn"));
    expect(screen.getByText(/第 4 步，共 4 步/)).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("onboarding-finish-btn"));
    expect(isOnboardingCompleted()).toBe(true);
  });

  it("#13：中文使用手册站点包含快速开始、QQ/163/沃邮箱/Gmail 教程、站内搜索与结果待确认排查", () => {
    expect(MANUAL_HTML).toContain("Smail 中文使用手册");
    expect(MANUAL_HTML).toContain('id="provider-qq"');
    expect(MANUAL_HTML).toContain('id="provider-163"');
    expect(MANUAL_HTML).toContain('id="provider-wo"');
    expect(MANUAL_HTML).toContain('id="provider-gmail"');
    expect(MANUAL_HTML).toContain("结果待确认");
    expect(MANUAL_HTML).toContain('id="search"');
  });
});
