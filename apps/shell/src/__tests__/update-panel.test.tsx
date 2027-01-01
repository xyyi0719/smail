import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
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
  parseUpdateError,
  runSharedUpdateCheck,
} from "../components/UpdatePanel";
import ToastViewport from "../components/ToastViewport";

describe("UpdatePanel 检查与静默更新", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    window.localStorage.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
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
    render(
      <>
        <UpdatePanel currentVersion="0.4.0" />
        <ToastViewport />
      </>,
    );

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
    render(
      <>
        <UpdatePanel currentVersion="0.4.0" />
        <ToastViewport />
      </>,
    );
    await user.click(screen.getByTestId("check-update-btn"));

    await waitFor(() => {
      expect(screen.getByTestId("update-feedback")).toHaveTextContent("当前已是最新版本");
    });
  });

  it("检查更新期间图标旋转并显示不确定进度条，完成后立即收起", async () => {
    let resolveCheck: (value: unknown) => void = () => {};
    invokeMock.mockImplementation(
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

    const checkingBox = screen.getByTestId("update-checking-progress");
    expect(checkingBox).toHaveTextContent("正在连接 GitHub 检查新版本…");
    expect(checkingBox.textContent).not.toContain("%");

    const progressBar = screen.getByRole("progressbar", { name: "正在检查更新" });
    expect(progressBar).not.toHaveAttribute("aria-valuenow");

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
      expect(screen.queryByTestId("update-checking-progress")).not.toBeInTheDocument();
    });
    expect(btn).not.toBeDisabled();
    expect(btn).toHaveTextContent("检查更新");
    expect(btn.querySelector("svg")).not.toHaveClass("spin");
  });

  it("命中限流时提示等待时长且不误导改代理，冷却到期后可重查并清除旧报错", async () => {
    vi.useFakeTimers();
    let callCount = 0;
    invokeMock.mockImplementation(async () => {
      callCount += 1;
      if (callCount === 1) {
        throw "[rate_limited:180] GitHub 接口请求过于频繁，请约 3 分钟后重试";
      }
      return {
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
      };
    });

    render(
      <>
        <UpdatePanel currentVersion="0.4.2" />
        <ToastViewport />
      </>,
    );
    const btn = screen.getByTestId("check-update-btn");

    await act(async () => {
      fireEvent.click(btn);
      await Promise.resolve();
    });

    const feedback = screen.getByTestId("update-feedback");
    expect(feedback).toHaveTextContent("请求过于频繁");
    expect(feedback).toHaveTextContent("约 3 分钟");
    expect(feedback.textContent).not.toContain("代理");
    expect(btn).toBeDisabled();
    expect(btn).toHaveTextContent("冷却中 3:00");

    // 冷却期内点击不会再次发起请求
    await act(async () => {
      vi.advanceTimersByTime(60_000);
    });
    expect(btn).toBeDisabled();
    expect(btn).toHaveTextContent("冷却中 2:00");
    expect(invokeMock).toHaveBeenCalledTimes(1);

    // 冷却到期后恢复可点
    await act(async () => {
      vi.advanceTimersByTime(120_000);
    });
    expect(btn).not.toBeDisabled();
    expect(btn).toHaveTextContent("检查更新");

    // 再次检查成功后清除旧报错
    await act(async () => {
      fireEvent.click(btn);
      await Promise.resolve();
    });
    expect(invokeMock).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId("update-feedback")).toHaveTextContent("当前已是最新版本");
    expect(screen.getByTestId("update-feedback").textContent).not.toContain("请求过于频繁");
  });

  it("访问被拒（[forbidden]）时不提示检查代理", async () => {
    invokeMock.mockRejectedValue("[forbidden] GitHub 拒绝访问更新接口（HTTP 403）");

    const user = userEvent.setup();
    render(
      <>
        <UpdatePanel currentVersion="0.4.2" />
        <ToastViewport />
      </>,
    );
    await user.click(screen.getByTestId("check-update-btn"));

    await waitFor(() => {
      expect(screen.getByTestId("update-feedback")).toHaveTextContent("拒绝访问更新接口");
    });
    expect(screen.getByTestId("update-feedback").textContent).not.toContain("代理");
  });

  it("网络错误（[network]）时正常提示检查网络或代理设置", async () => {
    invokeMock.mockRejectedValue("[network] 无法连接 GitHub 检查更新：timeout");

    const user = userEvent.setup();
    render(
      <>
        <UpdatePanel currentVersion="0.4.2" />
        <ToastViewport />
      </>,
    );
    await user.click(screen.getByTestId("check-update-btn"));

    await waitFor(() => {
      expect(screen.getByTestId("update-feedback")).toHaveTextContent(
        "暂时无法连接 GitHub 检查更新，请检查网络或代理设置后重试。",
      );
    });
  });

  it("parseUpdateError 准确解析各类错误前缀并兼容旧限流文案", () => {
    expect(parseUpdateError("[rate_limited:90] x")).toMatchObject({
      kind: "rate_limited",
      retryAfterSecs: 90,
    });
    expect(parseUpdateError("GitHub 接口请求过于频繁，请稍后再试").kind).toBe("rate_limited");
    expect(parseUpdateError("[forbidden] deny").kind).toBe("forbidden");
    expect(parseUpdateError("[http:502] bad gateway")).toMatchObject({
      kind: "http",
      statusCode: 502,
    });
    expect(parseUpdateError("[http:502] bad gateway").message).not.toContain("代理");
    expect(parseUpdateError("[network] connection reset").kind).toBe("network");
  });

  it("并发调用 runSharedUpdateCheck 时单飞复用同一请求避免重复消耗限流额度 (#59)", async () => {
    let resolveCheck!: (val: unknown) => void;
    invokeMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveCheck = resolve;
        }),
    );

    const p1 = runSharedUpdateCheck();
    const p2 = runSharedUpdateCheck();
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
