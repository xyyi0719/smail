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

import UpdatePanel from "../components/UpdatePanel";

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
});
