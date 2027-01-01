#!/usr/bin/env python3
"""从 CHANGELOG.md 提取指定版本的中文更新说明，并附带各平台安装包选型指南。"""

from __future__ import annotations

import pathlib
import re
import sys


DOWNLOAD_GUIDE = """\
## 安装包下载说明

| 平台 | 文件名 | 说明 |
| --- | --- | --- |
| **Windows (x64)** | `Smail_{ver}_x64-setup.exe` | 简体中文安装向导，默认优先安装到非系统盘，支持应用内签名在线更新 |
| **Linux (x64)** | `Smail_{ver}_amd64.deb` | Debian / Ubuntu 系系统安装包 |
| **Linux (x64)** | `Smail_{ver}_amd64.AppImage` | 通用免安装便携包，支持应用内签名在线更新 |
| **Android (ARMv8 64位)** | `Smail_{ver}_android-arm64-v8a.apk` | **绝大多数现代安卓手机推荐**，包体更小 |
| **Android (ARMv7 32位)** | `Smail_{ver}_android-armeabi-v7a.apk` | 老旧 32 位安卓设备兼容包 |
| **Android (通用包)** | `Smail_{ver}_android-universal.apk` | 包含 ARMv8 + ARMv7，不确定机型时下载 |

> 注：附件中的 `latest.json` 仅供客户端内置在线更新器校验版本与签名使用，手动下载安装时无需下载。
"""


def extract_section(changelog_text: str, version: str) -> str:
    pattern = re.compile(
        rf"^##\s+\[?v?{re.escape(version)}\]?[^\n]*\n(.*?)(?=^##\s+|\Z)",
        re.MULTILINE | re.DOTALL,
    )
    match = pattern.search(changelog_text)
    if not match:
        return ""
    return match.group(1).strip()


def main() -> int:
    if len(sys.argv) != 4:
        print(
            "用法: extract_release_notes.py <changelog_md> <tag> <out_md>",
            file=sys.stderr,
        )
        return 2

    changelog_path = pathlib.Path(sys.argv[1])
    tag = sys.argv[2].strip()
    out_path = pathlib.Path(sys.argv[3])
    version = tag.lstrip("vV")

    section = ""
    if changelog_path.is_file():
        section = extract_section(changelog_path.read_text(encoding="utf-8"), version)

    parts = [f"# Smail {tag} 更新说明"]
    if section:
        parts.append(section)
    else:
        parts.append(f"Smail {tag} 正式发布。")
    parts.append(DOWNLOAD_GUIDE.format(ver=version).strip())

    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text("\n\n".join(parts) + "\n", encoding="utf-8")
    print(f"已生成发布说明 {out_path}（版本 {version}，命中 CHANGELOG：{bool(section)}）")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
