import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const invokeMock = vi.fn();
let progressListener: ((event: { payload: unknown }) => void) | null = null;

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn((event: string, cb: (e: { payload: unknown }) => void) => {
    if (event === "update://progress") progressListener = cb;
    return Promise.resolve(() => {
      progressListener = null;
    });
  }),
}));

vi.mock("@tauri-apps/plugin-opener", () => ({
  openUrl: vi.fn().mockResolvedValue(undefined),
}));

import UpdatePanel, {
  describeUpdateCheckError,
  runUpdateCheck,
} from "../components/UpdatePanel";

describe("UpdatePanel 检查与静默更新", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    window.localStorage.clear();
  });

  it("检查到新版本后支持一键触发静默更新", async () => {
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "check_for_update") {
        return {
          currentVersion: "0.4.0",
          latestVersion: "0.4.1",
          hasUpdate: true,
          releaseUrl: "https://github.com/xyyi0719/smail/releases/tag/v0.4.1",
          notes: "修复内联图片与安装器默认路径",
          publishedAt: "2026-12-28T10:00:00Z",
          assetName: "Smail_0.4.1_x64-setup.exe",
          assetUrl:
            "https://github.com/xyyi0719/smail/releases/download/v0.4.1/Smail_0.4.1_x64-setup.exe",
          assetSize: 6 * 1024 * 1024,
          assetSha256: "2abb0f7ae6a396187bd7ec7cf0f6b3fb2e03fe62dd9d36db9574def53489f697",
          supportsSilentUpdate: true,
          signedUpdater: true,
        };
      }
      if (cmd === "install_update") {
        progressListener?.({
          payload: {
            downloaded: 3 * 1024 * 1024,
            total: 6 * 1024 * 1024,
            percent: 50,
            stage: "downloading",
          },
        });
        return {
          status: "launched",
          path: "tauri-updater",
          sha256: "ed25519-verified",
          verified: true,
        };
      }
      return null;
    });

    const user = userEvent.setup();
    render(<UpdatePanel currentVersion="0.4.0" />);

    await user.click(screen.getByTestId("check-update-btn"));

    await waitFor(() => {
      expect(screen.getByTestId("update-available")).toBeInTheDocument();
    });
    expect(screen.getByTestId("install-update-btn")).toHaveTextContent("更新并重新打开");

    await user.click(screen.getByTestId("install-update-btn"));

    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith("install_update", {
        assetUrl:
          "https://github.com/xyyi0719/smail/releases/download/v0.4.1/Smail_0.4.1_x64-setup.exe",
        assetName: "Smail_0.4.1_x64-setup.exe",
        expectedSha256: "2abb0f7ae6a396187bd7ec7cf0f6b3fb2e03fe62dd9d36db9574def53489f697",
        silent: true,
        useSignedUpdater: true,
      });
    });
    expect(screen.getByTestId("update-progress")).toHaveTextContent("50%");
    expect(screen.getByTestId("update-feedback")).toHaveTextContent("已通过校验");
  });

  it("已是最新版本时显示提示", async () => {
    invokeMock.mockResolvedValue({
      currentVersion: "0.4.0",
      latestVersion: "0.4.0",
      hasUpdate: false,
      releaseUrl: "https://github.com/xyyi0719/smail/releases/tag/v0.4.0",
      notes: "",
      publishedAt: null,
      assetName: null,
      assetUrl: null,
      assetSize: null,
      assetSha256: null,
      supportsSilentUpdate: false,
    });

    const user = userEvent.setup();
    render(<UpdatePanel currentVersion="0.4.0" />);
    await user.click(screen.getByTestId("check-update-btn"));

    await waitFor(() => {
      expect(screen.getByTestId("update-feedback")).toHaveTextContent("当前已是最新版本");
    });
  });

  it("检查期间显示旋转图标与循环进度条，完成后停止并清除旧错误 (#59/#60)", async () => {
    let resolveCheck!: (val: unknown) => void;
    invokeMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveCheck = resolve;
        }),
    );

    const user = userEvent.setup();
    render(<UpdatePanel currentVersion="0.4.2" />);

    const btn = screen.getByTestId("check-update-btn");
    await user.click(btn);

    expect(btn).toBeDisabled();
    expect(btn).toHaveTextContent("检查中…");
    expect(btn.querySelector("svg")).toHaveClass("spin");

    const checkingBar = screen.getByTestId("update-checking-progress");
    const progressEl = checkingBar.querySelector('[role="progressbar"]');
    expect(progressEl).not.toBeNull();
    expect(progressEl).not.toHaveAttribute("aria-valuenow");
    expect(checkingBar).not.toHaveTextContent("%");

    resolveCheck({
      currentVersion: "0.4.2",
      latestVersion: "0.4.2",
      hasUpdate: false,
      releaseUrl: "https://github.com/xyyi0719/smail/releases/latest",
      notes: "",
      publishedAt: null,
      assetName: null,
      assetUrl: null,
      assetSize: null,
      assetSha256: null,
      supportsSilentUpdate: false,
    });

    await waitFor(() => {
      expect(screen.getByTestId("update-feedback")).toHaveTextContent("当前已是最新版本 v0.4.2");
    });
    expect(btn).not.toBeDisabled();
    expect(btn.querySelector("svg")).not.toHaveClass("spin");
    expect(screen.queryByTestId("update-checking-progress")).toBeNull();
  });

  it("区分限流、403 访问被拒与网络异常，限流时不提示检查代理且重试成功清除旧报错 (#59)", async () => {
    expect(
      describeUpdateCheckError("GitHub 接口请求过于频繁（HTTP 429），请在 2 分钟 后重试"),
    ).toContain("2 分钟");
    expect(
      describeUpdateCheckError("GitHub 接口请求过于频繁（HTTP 429），请在 2 分钟 后重试"),
    ).not.toContain("代理");
    expect(
      describeUpdateCheckError("GitHub 拒绝了检查更新请求（HTTP 403），可能是访问受限或策略拦截"),
    ).not.toContain("过于频繁");
    expect(
      describeUpdateCheckError("GitHub 拒绝了检查更新请求（HTTP 403），可能是访问受限或策略拦截"),
    ).not.toContain("代理");
    expect(describeUpdateCheckError("无法连接 GitHub 检查更新：dns error")).toContain("代理");

    invokeMock.mockRejectedValueOnce(
      "GitHub 接口请求过于频繁（HTTP 429），请在 2 分钟 后重试",
    );
    const user = userEvent.setup();
    render(<UpdatePanel currentVersion="0.4.2" />);

    await user.click(screen.getByTestId("check-update-btn"));
    await waitFor(() => {
      expect(screen.getByTestId("update-feedback")).toHaveTextContent("请求过于频繁");
    });
    expect(screen.getByTestId("update-feedback")).not.toHaveTextContent("代理");

    invokeMock.mockResolvedValueOnce({
      currentVersion: "0.4.2",
      latestVersion: "0.4.2",
      hasUpdate: false,
      releaseUrl: "https://github.com/xyyi0719/smail/releases/latest",
      notes: "",
      publishedAt: null,
      assetName: null,
      assetUrl: null,
      assetSize: null,
      assetSha256: null,
      supportsSilentUpdate: false,
    });
    await user.click(screen.getByTestId("check-update-btn"));
    await waitFor(() => {
      expect(screen.getByTestId("update-feedback")).toHaveTextContent("当前已是最新版本 v0.4.2");
    });
    expect(screen.getByTestId("update-feedback")).not.toHaveTextContent("请求过于频繁");
  });

  it("并发调用 runUpdateCheck 时单飞复用同一请求避免重复消耗限流额度 (#59)", async () => {
    let resolveCheck!: (val: unknown) => void;
    invokeMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveCheck = resolve;
        }),
    );

    const p1 = runUpdateCheck();
    const p2 = runUpdateCheck();
    expect(invokeMock).toHaveBeenCalledTimes(1);

    resolveCheck({
      currentVersion: "0.4.2",
      latestVersion: "0.4.2",
      hasUpdate: false,
      releaseUrl: "https://github.com/xyyi0719/smail/releases/latest",
      notes: "",
      publishedAt: null,
      assetName: null,
      assetUrl: null,
      assetSize: null,
      assetSha256: null,
      supportsSilentUpdate: false,
    });
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toEqual(r2);
  });
});
