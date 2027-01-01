#!/usr/bin/env python3
"""把 release 签名配置注入到 Tauri 生成的 Android gradle 文件里。

## 为什么需要这一步

`apps/shell/src-tauri/gen/` 整个在 `.gitignore` 里——CI 每次由
`tauri android build` **重新生成**这份 Gradle 工程。所以签名配置不能写在
仓库里的 `build.gradle.kts`（改了也不进版本库、CI 看不到），只能在生成之后注入。

## 注入什么

1. 在 `android {` 块里加 `signingConfigs { create("release") { … } }`，
   取值全来自**环境变量**（由 CI 的 secrets 注入，不落盘成文件常量）；
2. 把 `release` buildType 绑上这个签名配置。

## 幂等

已经在里面就跳过——重复执行不会插两遍。
"""
import io
import os
import shutil
import sys

MARK = "smail-release-signing"
MAIN_ACTIVITY_SRC = "apps/shell/src-tauri/android-overrides/MainActivity.kt"
MAIN_ACTIVITY_DST = (
    "apps/shell/src-tauri/gen/android/app/src/main/java/com/smail/app/MainActivity.kt"
)
RES_OVERRIDES_SRC = "apps/shell/src-tauri/android-overrides/res"
RES_OVERRIDES_DST = "apps/shell/src-tauri/gen/android/app/src/main/res"


def sync_main_activity() -> None:
    """把仓库维护的 MainActivity.kt（原生返回栈 + WindowInsets）覆盖到生成目录。"""
    if not os.path.exists(MAIN_ACTIVITY_SRC):
        return
    os.makedirs(os.path.dirname(MAIN_ACTIVITY_DST), exist_ok=True)
    shutil.copyfile(MAIN_ACTIVITY_SRC, MAIN_ACTIVITY_DST)
    print(f"已注入自定义 MainActivity 到 {MAIN_ACTIVITY_DST}")


def sync_android_res() -> None:
    """把仓库维护的自适应图标留白资源覆盖到生成目录，防止移动端图标左右过挤。"""
    if not os.path.isdir(RES_OVERRIDES_SRC):
        return
    copied = 0
    for root, _, files in os.walk(RES_OVERRIDES_SRC):
        rel_dir = os.path.relpath(root, RES_OVERRIDES_SRC)
        dst_dir = os.path.join(RES_OVERRIDES_DST, rel_dir) if rel_dir != "." else RES_OVERRIDES_DST
        os.makedirs(dst_dir, exist_ok=True)
        for name in files:
            shutil.copyfile(os.path.join(root, name), os.path.join(dst_dir, name))
            copied += 1
    print(f"已同步 {copied} 个自定义 Android 资源文件到 {RES_OVERRIDES_DST}")


def main() -> int:
    custom_path = len(sys.argv) > 1
    path = sys.argv[1] if custom_path else "apps/shell/src-tauri/gen/android/app/build.gradle.kts"
    if not custom_path:
        sync_main_activity()
        sync_android_res()
    s = io.open(path, encoding="utf-8").read()

    if MARK in s:
        print("签名配置已存在，跳过")
        return 0

    block = f'''
    // {MARK}：由 scripts/inject_android_signing.py 在构建期注入。
    // 所有取值来自环境变量（CI secrets），不写进版本库。
    signingConfigs {{
        create("release") {{
            storeFile = file(System.getenv("ANDROID_KEYSTORE_PATH"))
            storePassword = System.getenv("ANDROID_KEYSTORE_PASSWORD")
            keyAlias = System.getenv("ANDROID_KEY_ALIAS")
            keyPassword = System.getenv("ANDROID_KEY_PASSWORD")
        }}
    }}
'''
    if "android {" not in s:
        print("找不到 `android {`，文件结构变了？", file=sys.stderr)
        return 1
    s = s.replace("android {", "android {" + block, 1)

    # release buildType 绑签名
    if 'getByName("release") {' in s:
        s = s.replace(
            'getByName("release") {',
            'getByName("release") {\n            signingConfig = signingConfigs.getByName("release")',
            1,
        )
    else:
        print("找不到 release buildType", file=sys.stderr)
        return 1

    io.open(path, "w", encoding="utf-8").write(s)
    print(f"已注入签名配置到 {path}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
