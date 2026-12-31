//! 桌面端原生顶部菜单栏与多语言切换（#67）。
//!
//! 根据应用语言（`zh-CN` / `zh-TW` / `en` / `system`）构建并热刷新原生顶部菜单，
//! 覆盖 macOS 顶部菜单栏与 Windows / Linux 应用菜单，并将动作桥接至前端事件或后台调度器。

use tauri::menu::{Menu, MenuBuilder, PredefinedMenuItem, SubmenuBuilder};
use tauri::{AppHandle, Emitter, Manager, Runtime};

use crate::state::AppState;

pub const MENU_ABOUT: &str = "app-about";
pub const MENU_SETTINGS: &str = "app-settings";
pub const MENU_COMPOSE: &str = "app-compose";
pub const MENU_SYNC: &str = "app-sync";
pub const MENU_SEARCH: &str = "app-search";
pub const MENU_TOGGLE_SIDEBAR: &str = "app-toggle-sidebar";
pub const MENU_SHORTCUTS: &str = "app-shortcuts";

/// 支持的应用界面语言。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AppLocale {
    ZhCn,
    ZhTw,
    En,
}

impl AppLocale {
    /// 从前端传入的语言标识解析目标语言；`"system"` 读取环境变量 `LC_ALL` / `LANG`。
    pub fn from_tag(tag: &str) -> Self {
        let trimmed = tag.trim();
        if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("system") {
            let env_lang = std::env::var("LC_ALL")
                .or_else(|_| std::env::var("LANG"))
                .unwrap_or_default();
            return Self::from_concrete_tag(&env_lang);
        }
        Self::from_concrete_tag(trimmed)
    }

    fn from_concrete_tag(tag: &str) -> Self {
        let lower = tag.to_ascii_lowercase();
        if lower.starts_with("en") {
            Self::En
        } else if lower.contains("tw")
            || lower.contains("hk")
            || lower.contains("mo")
            || lower.contains("hant")
        {
            Self::ZhTw
        } else {
            Self::ZhCn
        }
    }

    pub fn code(self) -> &'static str {
        match self {
            Self::ZhCn => "zh-CN",
            Self::ZhTw => "zh-TW",
            Self::En => "en",
        }
    }
}

/// 各语言对应的菜单文案集合。
#[derive(Debug, Clone, Copy)]
pub struct MenuStrings {
    pub about: &'static str,
    pub settings: &'static str,
    pub quit: &'static str,
    pub file: &'static str,
    pub compose: &'static str,
    pub sync_now: &'static str,
    pub close_window: &'static str,
    pub edit: &'static str,
    pub undo: &'static str,
    pub redo: &'static str,
    pub cut: &'static str,
    pub copy: &'static str,
    pub paste: &'static str,
    pub select_all: &'static str,
    pub view: &'static str,
    pub search: &'static str,
    pub toggle_sidebar: &'static str,
    pub window: &'static str,
    pub minimize: &'static str,
    pub help: &'static str,
    pub shortcuts: &'static str,
    pub tray_show: &'static str,
    pub tray_sync: &'static str,
    pub tray_autostart: &'static str,
    pub tray_quit: &'static str,
}

pub fn strings_for(locale: AppLocale) -> MenuStrings {
    match locale {
        AppLocale::ZhCn => MenuStrings {
            about: "关于 Smail",
            settings: "设置…",
            quit: "退出 Smail",
            file: "文件",
            compose: "写新邮件",
            sync_now: "立即同步",
            close_window: "关闭窗口",
            edit: "编辑",
            undo: "撤销",
            redo: "重做",
            cut: "剪切",
            copy: "复制",
            paste: "粘贴",
            select_all: "全选",
            view: "显示",
            search: "搜索邮件",
            toggle_sidebar: "收起 / 展开侧栏",
            window: "窗口",
            minimize: "最小化",
            help: "帮助",
            shortcuts: "键盘快捷键",
            tray_show: "显示主窗口",
            tray_sync: "立即同步",
            tray_autostart: "开机自启",
            tray_quit: "退出",
        },
        AppLocale::ZhTw => MenuStrings {
            about: "關於 Smail",
            settings: "設定…",
            quit: "結束 Smail",
            file: "檔案",
            compose: "撰寫新郵件",
            sync_now: "立即同步",
            close_window: "關閉視窗",
            edit: "編輯",
            undo: "還原",
            redo: "重做",
            cut: "剪下",
            copy: "拷貝",
            paste: "貼上",
            select_all: "全選",
            view: "檢視",
            search: "搜尋郵件",
            toggle_sidebar: "收合 / 展開側欄",
            window: "視窗",
            minimize: "最小化",
            help: "說明",
            shortcuts: "鍵盤快速鍵",
            tray_show: "顯示主視窗",
            tray_sync: "立即同步",
            tray_autostart: "開機自啟",
            tray_quit: "結束",
        },
        AppLocale::En => MenuStrings {
            about: "About Smail",
            settings: "Settings…",
            quit: "Quit Smail",
            file: "File",
            compose: "New Message",
            sync_now: "Sync Now",
            close_window: "Close Window",
            edit: "Edit",
            undo: "Undo",
            redo: "Redo",
            cut: "Cut",
            copy: "Copy",
            paste: "Paste",
            select_all: "Select All",
            view: "View",
            search: "Search Mail",
            toggle_sidebar: "Toggle Sidebar",
            window: "Window",
            minimize: "Minimize",
            help: "Help",
            shortcuts: "Keyboard Shortcuts",
            tray_show: "Show Smail",
            tray_sync: "Sync Now",
            tray_autostart: "Launch at Login",
            tray_quit: "Quit",
        },
    }
}

/// 按指定语言构建应用顶部菜单。
pub fn build_menu<R: Runtime>(app: &AppHandle<R>, locale: AppLocale) -> tauri::Result<Menu<R>> {
    let s = strings_for(locale);

    let file_menu = SubmenuBuilder::new(app, s.file)
        .text(MENU_COMPOSE, s.compose)
        .text(MENU_SYNC, s.sync_now)
        .separator()
        .item(&PredefinedMenuItem::close_window(
            app,
            Some(s.close_window),
        )?)
        .build()?;

    let edit_menu = SubmenuBuilder::new(app, s.edit)
        .item(&PredefinedMenuItem::undo(app, Some(s.undo))?)
        .item(&PredefinedMenuItem::redo(app, Some(s.redo))?)
        .separator()
        .item(&PredefinedMenuItem::cut(app, Some(s.cut))?)
        .item(&PredefinedMenuItem::copy(app, Some(s.copy))?)
        .item(&PredefinedMenuItem::paste(app, Some(s.paste))?)
        .item(&PredefinedMenuItem::select_all(app, Some(s.select_all))?)
        .build()?;

    let view_menu = SubmenuBuilder::new(app, s.view)
        .text(MENU_SEARCH, s.search)
        .text(MENU_TOGGLE_SIDEBAR, s.toggle_sidebar)
        .build()?;

    let window_menu = SubmenuBuilder::new(app, s.window)
        .item(&PredefinedMenuItem::minimize(app, Some(s.minimize))?)
        .build()?;

    let help_menu = SubmenuBuilder::new(app, s.help)
        .text(MENU_SHORTCUTS, s.shortcuts)
        .text(MENU_ABOUT, s.about)
        .build()?;

    let mut root = MenuBuilder::new(app);

    #[cfg(target_os = "macos")]
    {
        let app_submenu = SubmenuBuilder::new(app, "Smail")
            .text(MENU_ABOUT, s.about)
            .separator()
            .text(MENU_SETTINGS, s.settings)
            .separator()
            .item(&PredefinedMenuItem::hide(app, None)?)
            .item(&PredefinedMenuItem::hide_others(app, None)?)
            .item(&PredefinedMenuItem::show_all(app, None)?)
            .separator()
            .item(&PredefinedMenuItem::quit(app, Some(s.quit))?)
            .build()?;
        root = root.item(&app_submenu);
    }

    #[cfg(not(target_os = "macos"))]
    {
        let _ = (s.quit, MENU_SETTINGS);
        let app_file_menu = SubmenuBuilder::new(app, s.file)
            .text(MENU_COMPOSE, s.compose)
            .text(MENU_SYNC, s.sync_now)
            .separator()
            .text(MENU_SETTINGS, s.settings)
            .separator()
            .item(&PredefinedMenuItem::close_window(
                app,
                Some(s.close_window),
            )?)
            .item(&PredefinedMenuItem::quit(app, Some(s.quit))?)
            .build()?;
        let _ = file_menu;
        root = root.item(&app_file_menu);
    }

    #[cfg(target_os = "macos")]
    {
        root = root.item(&file_menu);
    }

    root.item(&edit_menu)
        .item(&view_menu)
        .item(&window_menu)
        .item(&help_menu)
        .build()
}

/// 安装或热刷新原生菜单，并同步刷新托盘语言。
pub fn apply_locale<R: Runtime>(app: &AppHandle<R>, locale: AppLocale) -> tauri::Result<()> {
    let menu = build_menu(app, locale)?;
    app.set_menu(menu)?;
    crate::tray::refresh_locale(app, locale);
    Ok(())
}

/// 处理顶部菜单点击事件。
pub fn handle_menu_event<R: Runtime>(app: &AppHandle<R>, menu_id: &str) {
    match menu_id {
        MENU_ABOUT => {
            crate::tray::show_main_window(app);
            let _ = app.emit("menu://open-about", ());
        }
        MENU_SETTINGS => {
            crate::tray::show_main_window(app);
            let _ = app.emit("menu://open-settings", ());
        }
        MENU_COMPOSE => {
            crate::tray::show_main_window(app);
            let _ = app.emit("menu://compose", ());
        }
        MENU_SYNC => {
            let state = app.state::<AppState>();
            crate::service::scheduler::wake_all(&state.scheduler);
        }
        MENU_SEARCH => {
            crate::tray::show_main_window(app);
            let _ = app.emit("menu://search", ());
        }
        MENU_TOGGLE_SIDEBAR => {
            let _ = app.emit("menu://toggle-sidebar", ());
        }
        MENU_SHORTCUTS => {
            crate::tray::show_main_window(app);
            let _ = app.emit("menu://shortcuts", ());
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_locale_tags_cleanly() {
        assert_eq!(AppLocale::from_tag("zh-CN"), AppLocale::ZhCn);
        assert_eq!(AppLocale::from_tag("zh-TW"), AppLocale::ZhTw);
        assert_eq!(AppLocale::from_tag("zh-HK"), AppLocale::ZhTw);
        assert_eq!(AppLocale::from_tag("en-US"), AppLocale::En);
        assert_eq!(AppLocale::from_tag("en"), AppLocale::En);
    }

    #[test]
    fn provides_distinct_strings_per_locale() {
        let cn = strings_for(AppLocale::ZhCn);
        let tw = strings_for(AppLocale::ZhTw);
        let en = strings_for(AppLocale::En);
        assert_eq!(cn.settings, "设置…");
        assert_eq!(tw.settings, "設定…");
        assert_eq!(en.settings, "Settings…");
        assert_eq!(en.tray_show, "Show Smail");
    }
}
