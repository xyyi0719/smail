import { useEffect, useState } from "react";
import {
  avatarHue,
  avatarInitial,
  extractEmailDomain,
  isDomainAvatarEnabled,
  peekClientDomainAvatar,
  requestDomainAvatar,
  subscribeDomainAvatarSetting,
} from "../avatar";

interface Props {
  /** 发件人邮箱地址（用于色相哈希与提取品牌域名）。 */
  email: string;
  /** 发件人显示名（回退首字母时优先使用）。 */
  name?: string;
  /** 附加样式类。 */
  className?: string;
}

/**
 * 发件人头像：开启「品牌域名 Logo」时按域名加载本地缓存图标，加载中或失败自动回退为首字母色块。
 */
export default function SenderAvatar({ email, name, className }: Props) {
  const [enabled, setEnabled] = useState<boolean>(() => isDomainAvatarEnabled());
  const domain = enabled ? extractEmailDomain(email) : null;
  const cached = domain ? peekClientDomainAvatar(domain) : undefined;
  const [src, setSrc] = useState<string | null>(() => (cached ? cached : null));
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => subscribeDomainAvatarSetting(setEnabled), []);

  useEffect(() => {
    setImgFailed(false);
    if (!domain) {
      setSrc(null);
      return;
    }
    const hit = peekClientDomainAvatar(domain);
    if (hit !== undefined) {
      setSrc(hit);
      return;
    }
    setSrc(null);
    let disposed = false;
    void requestDomainAvatar(domain).then((uri) => {
      if (!disposed) setSrc(uri);
    });
    return () => {
      disposed = true;
    };
  }, [domain]);

  const hue = avatarHue(email);
  const initial = avatarInitial(name || email || "?");
  const showLogo = Boolean(enabled && src && !imgFailed);
  const cls = [
    "row-avatar",
    showLogo ? "row-avatar-img" : "",
    className ?? "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <span className={cls} aria-hidden="true" data-hue={hue}>
      {showLogo ? (
        <img
          src={src!}
          alt=""
          className="row-avatar-logo"
          decoding="async"
          onError={() => setImgFailed(true)}
        />
      ) : (
        initial
      )}
    </span>
  );
}
