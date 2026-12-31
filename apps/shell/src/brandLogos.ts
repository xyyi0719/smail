import { extractEmailDomain } from "./avatar";
import type { ProviderKind } from "./types";

/** 首批离线彩色邮箱账号服务商标识（11 家）。 */
export type AccountBrandId =
  | "gmail"
  | "outlook"
  | "icloud"
  | "qq"
  | "netease_163"
  | "netease_126"
  | "wo"
  | "netease_enterprise"
  | "tencent_enterprise"
  | "yahoo"
  | "proton";

/** 首批离线彩色常见发件人品牌标识（14 家）。 */
export type SenderBrandId =
  | "steam"
  | "github"
  | "gitlab"
  | "apple"
  | "google"
  | "microsoft"
  | "openai"
  | "amazon"
  | "paypal"
  | "jd"
  | "taobao"
  | "alipay"
  | "wechat"
  | "bilibili";

export type BrandTone = "color" | "mono";

export interface AccountBrandMeta {
  id: AccountBrandId;
  label: string;
  domains: readonly string[];
  tone: BrandTone;
}

export interface SenderBrandMeta {
  id: SenderBrandId;
  label: string;
  domains: readonly string[];
  tone: BrandTone;
}

/** 账号服务商离线品牌元数据表（11 家）。 */
export const ACCOUNT_BRANDS: Record<AccountBrandId, AccountBrandMeta> = {
  gmail: {
    id: "gmail",
    label: "Gmail",
    domains: ["gmail.com", "googlemail.com"],
    tone: "color",
  },
  outlook: {
    id: "outlook",
    label: "Outlook",
    domains: ["outlook.com", "hotmail.com", "live.com", "msn.com", "outlook.cn"],
    tone: "color",
  },
  icloud: {
    id: "icloud",
    label: "iCloud",
    domains: ["icloud.com", "me.com", "mac.com"],
    tone: "color",
  },
  qq: {
    id: "qq",
    label: "QQ 邮箱",
    domains: ["qq.com", "foxmail.com", "vip.qq.com"],
    tone: "color",
  },
  netease_163: {
    id: "netease_163",
    label: "163 邮箱",
    domains: ["163.com", "vip.163.com"],
    tone: "color",
  },
  netease_126: {
    id: "netease_126",
    label: "126 邮箱",
    domains: ["126.com", "vip.126.com"],
    tone: "color",
  },
  wo: {
    id: "wo",
    label: "沃邮箱",
    domains: ["wo.cn"],
    tone: "color",
  },
  netease_enterprise: {
    id: "netease_enterprise",
    label: "网易企业邮",
    domains: ["qiye.163.com"],
    tone: "color",
  },
  tencent_enterprise: {
    id: "tencent_enterprise",
    label: "腾讯企业邮",
    domains: ["exmail.qq.com"],
    tone: "color",
  },
  yahoo: {
    id: "yahoo",
    label: "Yahoo",
    domains: ["yahoo.com", "yahoo.co.jp", "yahoo.co.uk", "yahoo.cn", "ymail.com"],
    tone: "color",
  },
  proton: {
    id: "proton",
    label: "Proton Mail",
    domains: ["proton.me", "protonmail.com", "protonmail.ch", "pm.me"],
    tone: "color",
  },
};

export const ACCOUNT_BRAND_LIST: readonly AccountBrandMeta[] = [
  ACCOUNT_BRANDS.gmail,
  ACCOUNT_BRANDS.outlook,
  ACCOUNT_BRANDS.icloud,
  ACCOUNT_BRANDS.qq,
  ACCOUNT_BRANDS.netease_163,
  ACCOUNT_BRANDS.netease_126,
  ACCOUNT_BRANDS.wo,
  ACCOUNT_BRANDS.netease_enterprise,
  ACCOUNT_BRANDS.tencent_enterprise,
  ACCOUNT_BRANDS.yahoo,
  ACCOUNT_BRANDS.proton,
];

/**
 * 常见发件人品牌严格域名白名单（14 家）。
 *
 * 安全红线：
 * 1. 只匹配邮箱 `@` 后的真实域名或官方子域名；
 * 2. 绝不收录个人免费邮箱域名（`gmail.com` / `qq.com` / `163.com` / `outlook.com` / `icloud.com` 等），
 *    避免把普通个人来信误显示为官方品牌；
 * 3. 绝不按发件人显示名（display name）匹配，防止显示名仿冒。
 */
export const SENDER_BRANDS: Record<SenderBrandId, SenderBrandMeta> = {
  steam: {
    id: "steam",
    label: "Steam",
    domains: ["steampowered.com", "steamcommunity.com", "valvesoftware.com"],
    tone: "color",
  },
  github: {
    id: "github",
    label: "GitHub",
    domains: ["github.com"],
    tone: "mono",
  },
  gitlab: {
    id: "gitlab",
    label: "GitLab",
    domains: ["gitlab.com"],
    tone: "color",
  },
  apple: {
    id: "apple",
    label: "Apple",
    domains: ["apple.com"],
    tone: "mono",
  },
  google: {
    id: "google",
    label: "Google",
    domains: ["google.com"],
    tone: "color",
  },
  microsoft: {
    id: "microsoft",
    label: "Microsoft",
    domains: ["microsoft.com"],
    tone: "color",
  },
  openai: {
    id: "openai",
    label: "OpenAI",
    domains: ["openai.com"],
    tone: "mono",
  },
  amazon: {
    id: "amazon",
    label: "Amazon",
    domains: ["amazon.com", "amazon.cn", "amazon.co.jp", "amazon.co.uk", "amazon.de"],
    tone: "color",
  },
  paypal: {
    id: "paypal",
    label: "PayPal",
    domains: ["paypal.com"],
    tone: "color",
  },
  jd: {
    id: "jd",
    label: "京东",
    domains: ["jd.com"],
    tone: "color",
  },
  taobao: {
    id: "taobao",
    label: "淘宝",
    domains: ["taobao.com"],
    tone: "color",
  },
  alipay: {
    id: "alipay",
    label: "支付宝",
    domains: ["alipay.com"],
    tone: "color",
  },
  wechat: {
    id: "wechat",
    label: "微信",
    domains: ["wechat.com", "weixin.qq.com", "wx.qq.com"],
    tone: "color",
  },
  bilibili: {
    id: "bilibili",
    label: "哔哩哔哩",
    domains: ["bilibili.com"],
    tone: "color",
  },
};

export const SENDER_BRAND_LIST: readonly SenderBrandMeta[] = [
  SENDER_BRANDS.steam,
  SENDER_BRANDS.github,
  SENDER_BRANDS.gitlab,
  SENDER_BRANDS.apple,
  SENDER_BRANDS.google,
  SENDER_BRANDS.microsoft,
  SENDER_BRANDS.openai,
  SENDER_BRANDS.amazon,
  SENDER_BRANDS.paypal,
  SENDER_BRANDS.jd,
  SENDER_BRANDS.taobao,
  SENDER_BRANDS.alipay,
  SENDER_BRANDS.wechat,
  SENDER_BRANDS.bilibili,
];

const ACCOUNT_DOMAIN_MATCH_ORDER: readonly AccountBrandId[] = [
  "tencent_enterprise",
  "netease_enterprise",
  "gmail",
  "outlook",
  "icloud",
  "qq",
  "netease_163",
  "netease_126",
  "wo",
  "yahoo",
  "proton",
];

const PERSONAL_QQ_DOMAINS = new Set(["qq.com", "foxmail.com", "vip.qq.com"]);

const PROVIDER_BRAND_MAP: Partial<Record<ProviderKind, AccountBrandId>> = {
  google: "gmail",
  exchange: "outlook",
  tencent: "qq",
  netease_163: "netease_163",
  netease_126: "netease_126",
  wo: "wo",
  netease_enterprise: "netease_enterprise",
};

/** 仅匹配完整域名或官方子域名（`a.b` 匹配 `b`，拒绝 `evil-b` 与 `b.evil`）。 */
export function domainMatches(host: string, allowedDomain: string): boolean {
  const normalizedHost = host.trim().toLowerCase().replace(/\.+$/, "");
  const normalizedAllowed = allowedDomain.trim().toLowerCase().replace(/\.+$/, "");
  if (!normalizedHost || !normalizedAllowed) return false;
  return (
    normalizedHost === normalizedAllowed ||
    normalizedHost.endsWith(`.${normalizedAllowed}`)
  );
}

/**
 * 严格提取邮箱地址 `@` 后的真实域名。
 * - 若包含 `Name <addr@host>`，仅取最后一个尖括号内的地址；
 * - 拒绝带空白或伪造结构的非规范字符串，绝不读取显示名。
 */
export function extractStrictEmailDomain(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  let address = trimmed;
  const angleMatch = trimmed.match(/<([^<>]+)>$/);
  if (angleMatch) {
    address = angleMatch[1]!.trim();
  } else if (trimmed.includes("<") || trimmed.includes(">")) {
    return null;
  }

  // 去掉包裹整段地址的成对引号后，仍含空白则拒绝解析。
  const unquoted = address.replace(/^["']+|["']+$/g, "").trim();
  if (!unquoted || /\s/.test(unquoted)) return null;

  return extractEmailDomain(unquoted);
}

/** 按域名严格解析常见发件人品牌（未命中或为个人免费邮箱时返回 `null`）。 */
export function resolveSenderBrand(email: string): SenderBrandId | null {
  const host = extractStrictEmailDomain(email);
  if (!host) return null;

  for (const meta of SENDER_BRAND_LIST) {
    if (meta.domains.some((allowed) => domainMatches(host, allowed))) {
      return meta.id;
    }
  }
  return null;
}

/** 根据服务商 preset key 查找对应的账号品牌（供添加账户预设画廊使用）。 */
export function resolveAccountBrandByProvider(
  provider: ProviderKind,
): AccountBrandId | null {
  return PROVIDER_BRAND_MAP[provider] ?? null;
}

/**
 * 根据账户的 `provider` 与 `email` 域名精确解析账号服务商品牌。
 * 优先级：明确域名规则 > 腾讯自定义企业域名推断 > `provider` 预设映射。
 */
export function resolveAccountBrand(account: {
  provider: ProviderKind;
  email: string;
}): AccountBrandId | null {
  const host = extractStrictEmailDomain(account.email);

  if (host) {
    for (const id of ACCOUNT_DOMAIN_MATCH_ORDER) {
      const meta = ACCOUNT_BRANDS[id];
      if (meta.domains.some((allowed) => domainMatches(host, allowed))) {
        return id;
      }
    }

    if (
      account.provider === "tencent" &&
      !Array.from(PERSONAL_QQ_DOMAINS).some((allowed) => domainMatches(host, allowed))
    ) {
      return "tencent_enterprise";
    }
  }

  return resolveAccountBrandByProvider(account.provider);
}
