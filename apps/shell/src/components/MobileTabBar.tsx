import { Mail, Settings, SquarePen } from "lucide-react";

/**
 * 移动端底部悬浮 dock（首页 / 设置）+ 右下角圆形写邮件按钮。
 *
 * 参考设计（2026-12-18）：底部是一个居中的玻璃胶囊，里面只有「首页」「设置」
 * 两项；写邮件是右下角的圆形按钮（SquarePen）。
 *
 * 文件夹导航与账户切换不在 dock 里——它们在标题下的「全部邮箱 ▾」弹层里。
 */
export default function MobileTabBar({
  onHome,
  onSettings,
  onCompose,
  composeDisabled,
}: {
  onHome: () => void;
  onSettings: () => void;
  onCompose: () => void;
  composeDisabled: boolean;
}) {
  return (
    <>
      <nav className="tabbar" aria-label="主导航">
        <button
          type="button"
          className="tabbar-item tabbar-item-active"
          aria-current="page"
          onClick={onHome}
        >
          <Mail size={22} strokeWidth={1.9} aria-hidden="true" />
          <span className="tabbar-label">首页</span>
        </button>
        <button type="button" className="tabbar-item" onClick={onSettings}>
          <Settings size={22} strokeWidth={1.9} aria-hidden="true" />
          <span className="tabbar-label">设置</span>
        </button>
      </nav>

      <button
        type="button"
        className="fab"
        onClick={onCompose}
        disabled={composeDisabled}
        aria-label="写邮件"
        title={composeDisabled ? "先添加一个账户" : "写邮件"}
      >
        <SquarePen size={20} strokeWidth={1.9} />
      </button>
    </>
  );
}
