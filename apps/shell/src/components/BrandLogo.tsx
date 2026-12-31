import { useId, type ReactNode } from "react";
import {
  ACCOUNT_BRANDS,
  resolveAccountBrand,
  resolveAccountBrandByProvider,
  SENDER_BRANDS,
  type AccountBrandId,
  type SenderBrandId,
} from "../brandLogos";
import type { ProviderKind } from "../types";
import "../styles/brand-logos.css";

function useSafeSvgId(prefix: string): string {
  const raw = useId();
  return `${prefix}-${raw.replace(/[^a-zA-Z0-9_-]/g, "")}`;
}

function renderAccountBrandSvg(id: AccountBrandId, gradId: string): ReactNode {
  switch (id) {
    case "gmail":
      return (
        <svg viewBox="0 0 24 24" className="brand-logo-svg brand-logo-svg-padded" aria-hidden="true">
          <path d="M2 7.2V18a1.5 1.5 0 0 0 1.5 1.5H6V11.2l6 4.5 6-4.5v8.3h2.5A1.5 1.5 0 0 0 22 18V7.2c0-1.6-1.8-2.5-3.1-1.5L12 10.9 5.1 5.7C3.8 4.7 2 5.6 2 7.2Z" fill="#EA4335" />
          <path d="M2 7.2V18a1.5 1.5 0 0 0 1.5 1.5H6v-8.3L2 8.2V7.2Z" fill="#4285F4" />
          <path d="M22 7.2V18a1.5 1.5 0 0 1-1.5 1.5H18v-8.3l4-3V7.2Z" fill="#34A853" />
          <path d="M18 6.4v4.8l4-3V7.2c0-1.6-1.8-2.5-3.1-1.5L18 6.4Z" fill="#FBBC05" />
          <path d="M6 6.4v4.8l-4-3V7.2c0-1.6 1.8-2.5 3.1-1.5L6 6.4Z" fill="#C5221F" />
        </svg>
      );
    case "outlook":
      return (
        <svg viewBox="0 0 24 24" className="brand-logo-svg brand-logo-svg-padded" aria-hidden="true">
          <rect x="8" y="4.5" width="13.5" height="15" rx="2" fill="#28A8EA" />
          <path d="M8 6.5 14.75 11.5 21.5 6.5V17.5a2 2 0 0 1-2 2H10a2 2 0 0 1-2-2V6.5Z" fill="#0078D4" />
          <path d="M8 17.5 14.75 11.5 21.5 17.5a2 2 0 0 1-2 2H10a2 2 0 0 1-2-2Z" fill="#0364B8" />
          <rect x="2.5" y="7" width="11" height="11" rx="2" fill="#0F6CBD" />
          <circle cx="8" cy="12.5" r="3" fill="none" stroke="#FFFFFF" strokeWidth="1.9" />
        </svg>
      );
    case "icloud":
      return (
        <svg viewBox="0 0 24 24" className="brand-logo-svg brand-logo-svg-padded" aria-hidden="true">
          <defs>
            <linearGradient id={gradId} x1="0%" y1="0%" x2="0%" y2="100%">
              <stop offset="0%" stopColor="#64D2FF" />
              <stop offset="100%" stopColor="#0A84FF" />
            </linearGradient>
          </defs>
          <path
            d="M7.2 17.5h10.1a3.7 3.7 0 0 0 .5-7.37A5.2 5.2 0 0 0 7.7 8.4a4.1 4.1 0 0 0-.5 9.1Z"
            fill={`url(#${gradId})`}
          />
        </svg>
      );
    case "qq":
      return (
        <svg viewBox="0 0 24 24" className="brand-logo-svg" aria-hidden="true">
          <rect width="24" height="24" rx="5.5" fill="#12B7F5" />
          <ellipse cx="12" cy="12.8" rx="5.1" ry="5.6" fill="#1E293B" />
          <ellipse cx="12" cy="13.8" rx="3.4" ry="3.8" fill="#FFFFFF" />
          <circle cx="10.4" cy="9.5" r="0.85" fill="#FFFFFF" />
          <circle cx="13.6" cy="9.5" r="0.85" fill="#FFFFFF" />
          <path d="M9.6 11.2h4.8L12 12.6Z" fill="#F59E0B" />
          <path d="M7.7 12.8c1.5 1 7.1 1 8.6 0l-.5 1.8c-1.8.8-5.8.8-7.6 0Z" fill="#EF4444" />
        </svg>
      );
    case "netease_163":
      return (
        <svg viewBox="0 0 24 24" className="brand-logo-svg" aria-hidden="true">
          <rect width="24" height="24" rx="5.5" fill="#D92B2B" />
          <text
            x="12"
            y="15.4"
            textAnchor="middle"
            fill="#FFFFFF"
            fontSize="9.2"
            fontWeight="800"
            fontFamily="system-ui, -apple-system, sans-serif"
          >
            163
          </text>
        </svg>
      );
    case "netease_126":
      return (
        <svg viewBox="0 0 24 24" className="brand-logo-svg" aria-hidden="true">
          <rect width="24" height="24" rx="5.5" fill="#19A35E" />
          <text
            x="12"
            y="15.4"
            textAnchor="middle"
            fill="#FFFFFF"
            fontSize="9.2"
            fontWeight="800"
            fontFamily="system-ui, -apple-system, sans-serif"
          >
            126
          </text>
        </svg>
      );
    case "wo":
      return (
        <svg viewBox="0 0 24 24" className="brand-logo-svg" aria-hidden="true">
          <defs>
            <linearGradient id={gradId} x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="#FF6A00" />
              <stop offset="100%" stopColor="#E60012" />
            </linearGradient>
          </defs>
          <rect width="24" height="24" rx="5.5" fill={`url(#${gradId})`} />
          <text
            x="12"
            y="16.2"
            textAnchor="middle"
            fill="#FFFFFF"
            fontSize="12"
            fontWeight="800"
            fontFamily="system-ui, -apple-system, sans-serif"
          >
            沃
          </text>
        </svg>
      );
    case "netease_enterprise":
      return (
        <svg viewBox="0 0 24 24" className="brand-logo-svg" aria-hidden="true">
          <rect width="24" height="24" rx="5.5" fill="#1E3A8A" />
          <path d="M4.5 7.5h15v9h-15z" fill="#2563EB" />
          <path d="M4.5 7.5 12 13l7.5-5.5" fill="none" stroke="#FFFFFF" strokeWidth="1.8" strokeLinejoin="round" />
          <path d="M16.5 4.5h3v3z" fill="#DC2626" />
        </svg>
      );
    case "tencent_enterprise":
      return (
        <svg viewBox="0 0 24 24" className="brand-logo-svg" aria-hidden="true">
          <rect width="24" height="24" rx="5.5" fill="#0052D9" />
          <rect x="4.5" y="7.2" width="15" height="9.6" rx="1.2" fill="#006EFF" stroke="#FFFFFF" strokeWidth="1.2" />
          <path d="M4.8 7.6 12 13.1l7.2-5.5" fill="none" stroke="#FFFFFF" strokeWidth="1.8" strokeLinejoin="round" />
        </svg>
      );
    case "yahoo":
      return (
        <svg viewBox="0 0 24 24" className="brand-logo-svg" aria-hidden="true">
          <rect width="24" height="24" rx="5.5" fill="#6001D2" />
          <text
            x="11.8"
            y="16.5"
            textAnchor="middle"
            fill="#FFFFFF"
            fontSize="12.5"
            fontWeight="900"
            fontFamily="system-ui, -apple-system, sans-serif"
          >
            Y!
          </text>
        </svg>
      );
    case "proton":
      return (
        <svg viewBox="0 0 24 24" className="brand-logo-svg brand-logo-svg-padded" aria-hidden="true">
          <path d="M3.5 6.8a1.8 1.8 0 0 1 2.9-1.4l5.6 4.5 5.6-4.5a1.8 1.8 0 0 1 2.9 1.4v10.4a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2V6.8Z" fill="#6D4AFF" />
          <path d="M3.5 6.8 12 13.6l8.5-6.8V8.4L12 15.2 3.5 8.4V6.8Z" fill="#C4B5FD" />
          <path d="M12 13.6 3.5 19.2h15a2 2 0 0 0 2-2V6.8L12 13.6Z" fill="#4C1D95" opacity="0.28" />
        </svg>
      );
  }
}

function renderSenderBrandSvg(id: SenderBrandId, gradId: string): ReactNode {
  switch (id) {
    case "steam":
      return (
        <svg viewBox="0 0 24 24" className="brand-logo-svg" aria-hidden="true">
          <defs>
            <linearGradient id={gradId} x1="0%" y1="0%" x2="0%" y2="100%">
              <stop offset="0%" stopColor="#111D2E" />
              <stop offset="60%" stopColor="#1B3C59" />
              <stop offset="100%" stopColor="#1387B8" />
            </linearGradient>
          </defs>
          <circle cx="12" cy="12" r="12" fill={`url(#${gradId})`} />
          <path
            d="M2.2 14.3 8.8 17a3 3 0 0 0 5.6-1.2l3.7-2.6a3.9 3.9 0 1 0-3.9-3.9l-2.6 3.8a3 3 0 0 0-1.9.7L2.8 11"
            fill="#FFFFFF"
          />
          <circle cx="14.2" cy="9.3" r="2.2" fill="#1B3C59" />
          <circle cx="14.2" cy="9.3" r="1.2" fill="#FFFFFF" />
          <circle cx="11.4" cy="15.8" r="1.6" fill="#1B3C59" />
        </svg>
      );
    case "github":
      return (
        <svg viewBox="0 0 24 24" className="brand-logo-svg brand-logo-svg-padded" aria-hidden="true">
          <path
            fill="currentColor"
            d="M12 2.2a9.8 9.8 0 0 0-3.1 19.1c.5.1.7-.2.7-.5v-1.8c-2.7.6-3.3-1.2-3.3-1.2-.4-1.1-1.1-1.4-1.1-1.4-.9-.6.1-.6.1-.6 1 .1 1.5 1 1.5 1 .9 1.5 2.3 1.1 2.9.8.1-.6.3-1.1.6-1.3-2.2-.2-4.5-1.1-4.5-4.9 0-1.1.4-2 1-2.7-.1-.2-.4-1.2.1-2.6 0 0 .8-.3 2.7 1a9.4 9.4 0 0 1 4.9 0c1.9-1.3 2.7-1 2.7-1 .5 1.4.2 2.4.1 2.6.6.7 1 1.6 1 2.7 0 3.8-2.3 4.7-4.5 4.9.4.3.7.9.7 1.9v2.8c0 .3.2.6.7.5A9.8 9.8 0 0 0 12 2.2Z"
          />
        </svg>
      );
    case "gitlab":
      return (
        <svg viewBox="0 0 24 24" className="brand-logo-svg brand-logo-svg-padded" aria-hidden="true">
          <path d="M12 20.4 15.6 9.3H8.4L12 20.4Z" fill="#E24329" />
          <path d="M12 20.4 8.4 9.3H3.3L12 20.4Z" fill="#FC6D26" />
          <path d="M3.3 9.3 2.2 12.7a.8.8 0 0 0 .3.9L12 20.4 3.3 9.3Z" fill="#FCA326" />
          <path d="M3.3 9.3h5.1L6.2 2.6a.4.4 0 0 0-.8 0L3.3 9.3Z" fill="#E24329" />
          <path d="M12 20.4 15.6 9.3h5.1L12 20.4Z" fill="#FC6D26" />
          <path d="M20.7 9.3l1.1 3.4a.8.8 0 0 1-.3.9L12 20.4l8.7-11.1Z" fill="#FCA326" />
          <path d="M20.7 9.3h-5.1l2.2-6.7a.4.4 0 0 1 .8 0l2.1 6.7Z" fill="#E24329" />
        </svg>
      );
    case "apple":
      return (
        <svg viewBox="0 0 24 24" className="brand-logo-svg brand-logo-svg-padded" aria-hidden="true">
          <path
            fill="currentColor"
            d="M16.4 12.6c0-2 1.6-3 1.7-3.1-1-1.4-2.4-1.6-2.9-1.6-1.2-.1-2.4.7-3 .7s-1.6-.7-2.6-.7c-1.3 0-2.6.8-3.3 2-1.4 2.5-.4 6.2 1 8.2.7 1 1.5 2.1 2.5 2.1 1 0 1.4-.6 2.6-.6s1.5.6 2.6.6 1.8-1 2.5-2c.8-1.1 1.1-2.2 1.1-2.3-.1-.1-2.2-.9-2.2-3.3ZM14.4 6.6c.5-.7.9-1.6.8-2.6-.8 0-1.8.5-2.3 1.2-.5.6-.9 1.5-.8 2.5.9.1 1.8-.4 2.3-1.1Z"
          />
        </svg>
      );
    case "google":
      return (
        <svg viewBox="0 0 24 24" className="brand-logo-svg brand-logo-svg-padded" aria-hidden="true">
          <path d="M21.2 12.2c0-.7-.1-1.3-.2-1.9H12v3.6h5.2c-.2 1.2-.9 2.2-1.9 2.8v2.3h3c1.8-1.6 2.9-4.1 2.9-6.8Z" fill="#4285F4" />
          <path d="M12 21.5c2.6 0 4.8-.9 6.3-2.4l-3-2.3c-.9.6-2 1-3.3 1-2.6 0-4.7-1.7-5.5-4.1H3.4v2.4a9.5 9.5 0 0 0 8.6 5.4Z" fill="#34A853" />
          <path d="M6.5 13.7a5.7 5.7 0 0 1 0-3.4V7.9H3.4a9.5 9.5 0 0 0 0 8.2l3.1-2.4Z" fill="#FBBC05" />
          <path d="M12 6.2c1.4 0 2.7.5 3.7 1.4l2.7-2.7A9.4 9.4 0 0 0 12 2.5a9.5 9.5 0 0 0-8.6 5.4l3.1 2.4c.8-2.4 2.9-4.1 5.5-4.1Z" fill="#EA4335" />
        </svg>
      );
    case "microsoft":
      return (
        <svg viewBox="0 0 24 24" className="brand-logo-svg brand-logo-svg-padded" aria-hidden="true">
          <rect x="3" y="3" width="8.3" height="8.3" fill="#F25022" />
          <rect x="12.7" y="3" width="8.3" height="8.3" fill="#7FBA00" />
          <rect x="3" y="12.7" width="8.3" height="8.3" fill="#00A4EF" />
          <rect x="12.7" y="12.7" width="8.3" height="8.3" fill="#FFB900" />
        </svg>
      );
    case "openai":
      return (
        <svg viewBox="0 0 24 24" className="brand-logo-svg brand-logo-svg-padded" aria-hidden="true">
          <g fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
            <rect x="8.6" y="4.3" width="6.8" height="10.4" rx="3.4" />
            <rect x="8.6" y="4.3" width="6.8" height="10.4" rx="3.4" transform="rotate(60 12 12)" />
            <rect x="8.6" y="4.3" width="6.8" height="10.4" rx="3.4" transform="rotate(120 12 12)" />
            <rect x="8.6" y="4.3" width="6.8" height="10.4" rx="3.4" transform="rotate(180 12 12)" />
            <rect x="8.6" y="4.3" width="6.8" height="10.4" rx="3.4" transform="rotate(240 12 12)" />
            <rect x="8.6" y="4.3" width="6.8" height="10.4" rx="3.4" transform="rotate(300 12 12)" />
          </g>
        </svg>
      );
    case "amazon":
      return (
        <svg viewBox="0 0 24 24" className="brand-logo-svg brand-logo-svg-padded" aria-hidden="true">
          <text
            x="12"
            y="14.6"
            textAnchor="middle"
            fill="currentColor"
            fontSize="14.5"
            fontWeight="800"
            fontFamily="system-ui, -apple-system, sans-serif"
          >
            a
          </text>
          <path
            d="M4.8 17.5c4.2 2.8 9.6 2.8 13.7.3"
            fill="none"
            stroke="#FF9900"
            strokeWidth="2"
            strokeLinecap="round"
          />
          <path d="M16.9 16.5 19.6 17.2 18.2 19.7" fill="none" stroke="#FF9900" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case "paypal":
      return (
        <svg viewBox="0 0 24 24" className="brand-logo-svg brand-logo-svg-padded" aria-hidden="true">
          <path d="M7.2 4.5h5.8c3 0 4.8 1.5 4.3 4.3-.4 2.7-2.4 4.4-5.4 4.4H9.6l-1 6H5.2l2-14.7Z" fill="#003087" />
          <path d="M10.2 8.2h5.2c2.5 0 4 1.3 3.6 3.7-.4 2.3-2.1 3.7-4.7 3.7h-2.1l-.8 4.4H8.5l1.7-11.8Z" fill="#0079C1" />
          <path d="M10.2 8.2h4.2c-.3 3-2.3 5-5.3 5H9.6l.6-5Z" fill="#00457C" />
        </svg>
      );
    case "jd":
      return (
        <svg viewBox="0 0 24 24" className="brand-logo-svg" aria-hidden="true">
          <rect width="24" height="24" rx="5.5" fill="#E1251B" />
          <text
            x="12"
            y="16.2"
            textAnchor="middle"
            fill="#FFFFFF"
            fontSize="11.5"
            fontWeight="900"
            fontFamily="system-ui, -apple-system, sans-serif"
          >
            JD
          </text>
        </svg>
      );
    case "taobao":
      return (
        <svg viewBox="0 0 24 24" className="brand-logo-svg" aria-hidden="true">
          <defs>
            <linearGradient id={gradId} x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="#FF7A00" />
              <stop offset="100%" stopColor="#FF5000" />
            </linearGradient>
          </defs>
          <rect width="24" height="24" rx="5.5" fill={`url(#${gradId})`} />
          <text
            x="12"
            y="16.4"
            textAnchor="middle"
            fill="#FFFFFF"
            fontSize="12.5"
            fontWeight="800"
            fontFamily="system-ui, -apple-system, sans-serif"
          >
            淘
          </text>
        </svg>
      );
    case "alipay":
      return (
        <svg viewBox="0 0 24 24" className="brand-logo-svg" aria-hidden="true">
          <rect width="24" height="24" rx="5.5" fill="#1677FF" />
          <text
            x="12"
            y="16.4"
            textAnchor="middle"
            fill="#FFFFFF"
            fontSize="12.5"
            fontWeight="800"
            fontFamily="system-ui, -apple-system, sans-serif"
          >
            支
          </text>
        </svg>
      );
    case "wechat":
      return (
        <svg viewBox="0 0 24 24" className="brand-logo-svg" aria-hidden="true">
          <rect width="24" height="24" rx="5.5" fill="#07C160" />
          <ellipse cx="9.8" cy="10.8" rx="4.7" ry="4" fill="#FFFFFF" />
          <path d="m7.2 13.8-1 1.9 2.4-.9Z" fill="#FFFFFF" />
          <circle cx="8.3" cy="10.1" r="0.7" fill="#07C160" />
          <circle cx="11.3" cy="10.1" r="0.7" fill="#07C160" />
          <ellipse cx="14.7" cy="14.3" rx="3.9" ry="3.3" fill="#E8FAF0" stroke="#07C160" strokeWidth="0.9" />
          <path d="m16.6 16.7.9 1.6-2-.7Z" fill="#E8FAF0" />
          <circle cx="13.5" cy="13.9" r="0.55" fill="#07C160" />
          <circle cx="15.9" cy="13.9" r="0.55" fill="#07C160" />
        </svg>
      );
    case "bilibili":
      return (
        <svg viewBox="0 0 24 24" className="brand-logo-svg" aria-hidden="true">
          <rect width="24" height="24" rx="5.5" fill="#FB7299" />
          <path d="M8.5 5.4 10.7 7.8M15.5 5.4 13.3 7.8" stroke="#FFFFFF" strokeWidth="1.6" strokeLinecap="round" />
          <rect x="4.5" y="7.8" width="15" height="10.6" rx="2.6" fill="#FFFFFF" />
          <rect x="7.6" y="11.3" width="2.4" height="1.5" rx="0.7" fill="#23ADE5" />
          <rect x="14" y="11.3" width="2.4" height="1.5" rx="0.7" fill="#23ADE5" />
          <path d="M10.4 14.8c.5.5 2.7.5 3.2 0" fill="none" stroke="#FB7299" strokeWidth="1.3" strokeLinecap="round" />
        </svg>
      );
  }
}

export interface AccountBrandIconProps {
  account: { provider: ProviderKind; email: string };
  size?: number;
  className?: string;
  shape?: "circle" | "rounded";
  /** 无法识别为内置账号品牌时的兜底节点。 */
  fallback?: ReactNode;
}

/** 邮箱账号彩色品牌图标组件（未命中内置表时渲染 `fallback` 或 `null`）。 */
export function AccountBrandIcon({
  account,
  size = 18,
  className,
  shape = "circle",
  fallback = null,
}: AccountBrandIconProps) {
  const gradId = useSafeSvgId("acct-brand");
  const brandId = resolveAccountBrand(account);
  if (!brandId) return <>{fallback}</>;
  const meta = ACCOUNT_BRANDS[brandId];
  const cls = [
    "brand-logo",
    shape === "rounded" ? "brand-logo-rounded" : "brand-logo-circle",
    "brand-logo-badge",
    meta.tone === "mono" ? "brand-logo-mono" : "",
    className ?? "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <span
      className={cls}
      data-brand={brandId}
      data-brand-kind="account"
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      {renderAccountBrandSvg(brandId, gradId)}
    </span>
  );
}

/** 仅供添加账户预设画廊等仅知 `ProviderKind` 的场景使用的图标组件。 */
export function ProviderBrandIcon({
  provider,
  size = 40,
  className,
  fallback = null,
}: {
  provider: ProviderKind;
  size?: number;
  className?: string;
  fallback?: ReactNode;
}) {
  const gradId = useSafeSvgId("prov-brand");
  const brandId = resolveAccountBrandByProvider(provider);
  if (!brandId) return <>{fallback}</>;
  const meta = ACCOUNT_BRANDS[brandId];
  const cls = [
    "brand-logo",
    "brand-logo-rounded",
    "brand-logo-badge",
    meta.tone === "mono" ? "brand-logo-mono" : "",
    className ?? "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <span
      className={cls}
      data-brand={brandId}
      data-brand-kind="account"
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      {renderAccountBrandSvg(brandId, gradId)}
    </span>
  );
}

export interface SenderBrandIconProps {
  brand: SenderBrandId;
  size?: number | "full";
  className?: string;
  bare?: boolean;
}

/** 常见发件人彩色品牌图标组件（不做“已认证发件人”暗示）。 */
export function SenderBrandIcon({
  brand,
  size = 30,
  className,
  bare = false,
}: SenderBrandIconProps) {
  const gradId = useSafeSvgId("sender-brand");
  const meta = SENDER_BRANDS[brand];
  const cls = [
    "brand-logo",
    "brand-logo-circle",
    bare ? "" : "brand-logo-badge",
    meta.tone === "mono" ? "brand-logo-mono" : "",
    className ?? "",
  ]
    .filter(Boolean)
    .join(" ");

  const style =
    size === "full"
      ? { width: "100%", height: "100%" }
      : { width: size, height: size };

  return (
    <span
      className={cls}
      data-brand={brand}
      data-brand-kind="sender"
      style={style}
      aria-hidden="true"
    >
      {renderSenderBrandSvg(brand, gradId)}
    </span>
  );
}
