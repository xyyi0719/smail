#!/usr/bin/env python3
"""从构建产物中的 .sig 签名文件生成 Tauri v2 官方更新器所需的 latest.json。"""

from __future__ import annotations

import datetime as dt
import json
import pathlib
import sys
import urllib.parse


def main() -> int:
    if len(sys.argv) not in (4, 5):
        print(
            "用法: generate_latest_json.py <dist_dir> <tag> <out_json> [notes_md]",
            file=sys.stderr,
        )
        return 2

    dist_dir = pathlib.Path(sys.argv[1])
    tag = sys.argv[2].strip()
    out_path = pathlib.Path(sys.argv[3])
    notes_path = pathlib.Path(sys.argv[4]) if len(sys.argv) == 5 else None
    version = tag.lstrip("vV")
    base_url = f"https://github.com/xyyi0719/smail/releases/download/{tag}"

    platforms: dict[str, dict[str, str]] = {}

    def register(platform_key: str, sig_file: pathlib.Path) -> None:
        asset_name = sig_file.name[:-4]  # 去掉 .sig
        sig_text = sig_file.read_text(encoding="utf-8").strip()
        if not sig_text:
            return
        platforms[platform_key] = {
            "signature": sig_text,
            "url": f"{base_url}/{urllib.parse.quote(asset_name)}",
        }

    # Windows x64（优先 NSIS -setup.exe，兼容 .msi）
    win_sigs = sorted(dist_dir.glob("windows/**/*.sig"))
    win_nsis = [p for p in win_sigs if p.name.lower().endswith("-setup.exe.sig")]
    win_msi = [p for p in win_sigs if p.name.lower().endswith(".msi.sig")]
    if win_nsis:
        register("windows-x86_64", win_nsis[0])
    elif win_msi:
        register("windows-x86_64", win_msi[0])

    # Linux x64（优先 AppImage，Tauri 官方更新器原生支持原地替换）
    linux_sigs = sorted(dist_dir.glob("linux/**/*.sig"))
    linux_appimage = [p for p in linux_sigs if p.name.lower().endswith(".appimage.sig")]
    if linux_appimage:
        register("linux-x86_64", linux_appimage[0])

    # 预留 macOS（未来接入 macOS 构建后自动生效）
    for mac_sig in sorted(dist_dir.glob("macos/**/*.app.tar.gz.sig")):
        lower = mac_sig.name.lower()
        if "aarch64" in lower or "arm64" in lower:
            register("darwin-aarch64", mac_sig)
        elif "x64" in lower or "x86_64" in lower:
            register("darwin-x86_64", mac_sig)
        else:
            register("darwin-aarch64", mac_sig)
            register("darwin-x86_64", mac_sig)

    notes = f"Smail {tag} 正式发布"
    if notes_path and notes_path.is_file():
        raw_notes = notes_path.read_text(encoding="utf-8").strip()
        if raw_notes:
            # 去掉「安装包下载说明」表格部分，仅保留精炼的更新摘要给应用内弹窗展示
            summary = raw_notes.split("## 安装包下载说明", 1)[0].strip()
            if summary:
                notes = summary

    manifest = {
        "version": version,
        "notes": notes,
        "pub_date": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "platforms": platforms,
    }

    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"已生成 {out_path}，包含平台：{sorted(platforms.keys())}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
