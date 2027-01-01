import type { ProviderKind, SmtpAuth, TlsMode } from "./types";

export interface MatchedServerConfig {
  imapHost: string;
  imapPort: number;
  imapTls: TlsMode;
  smtpHost: string;
  smtpPort: number;
  smtpTls: TlsMode;
  smtpAuth: SmtpAuth;
}

export interface EmailMatchResult {
  matched: boolean;
  domain: string;
  provider: ProviderKind;
  displayLabel: string;
  server: MatchedServerConfig | null;
  sourceLabel: string;
  hint?: string;
}

export interface AuthCodeGuide {
  title: string;
  secretLabel: string;
  steps: string[];
  officialUrl: string;
  officialLinkLabel: string;
  note?: string;
}

export type SetupErrorCategory = "auth_failed" | "timeout" | "tls_error" | "unknown";

export interface SetupFailureDiagnosis {
  category: SetupErrorCategory;
  title: string;
  summary: string;
  localSteps: string[];
}

export interface TroubleshootInput {
  email: string;
  provider: ProviderKind;
  providerLabel: string;
  failedStep: string;
  rawError: string;
  imapHost: string;
  imapPort: number;
  imapTls: TlsMode;
  smtpHost: string;
  smtpPort: number;
  smtpTls: TlsMode;
  /** 仅用于本地脱敏抹除，绝不进入返回值或 AI 上下文。 */
  credential?: string;
  username?: string;
}

export interface SanitizedTroubleshootPayload {
  providerLabel: string;
  domainOnly: string;
  failedStep: string;
  errorCategory: SetupErrorCategory;
  sanitizedError: string;
  imapPort: number;
  imapTls: TlsMode;
  smtpPort: number;
  smtpTls: TlsMode;
}

interface DomainPresetEntry {
  domains: string[];
  provider: ProviderKind;
  displayLabel: string;
  sourceLabel: string;
  server: MatchedServerConfig;
  hint?: string;
}

/**
 * 本机域名自动匹配表（完全离线执行，绝不擅自发起外网查询）。
 *
 * 不修改 `types.ts` 中与 Rust 镜像锁定的 `PROVIDER_PRESETS`；
 * 扩展服务商（126、Outlook、iCloud、腾讯企业邮、Yahoo）集中维护在此处。
 */
const DOMAIN_PRESETS: DomainPresetEntry[] = [
  {
    domains: ["qq.com", "foxmail.com", "vip.qq.com"],
    provider: "tencent",
    displayLabel: "QQ 邮箱",
    sourceLabel: "已匹配 QQ 邮箱官方 IMAP/SMTP 参数",
    server: {
      imapHost: "imap.qq.com",
      imapPort: 993,
      imapTls: "implicit",
      smtpHost: "smtp.qq.com",
      smtpPort: 465,
      smtpTls: "implicit",
      smtpAuth: "login",
    },
  },
  {
    domains: ["exmail.qq.com"],
    provider: "tencent",
    displayLabel: "腾讯企业邮",
    sourceLabel: "已匹配腾讯企业邮官方 IMAP/SMTP 参数",
    server: {
      imapHost: "imap.exmail.qq.com",
      imapPort: 993,
      imapTls: "implicit",
      smtpHost: "smtp.exmail.qq.com",
      smtpPort: 465,
      smtpTls: "implicit",
      smtpAuth: "login",
    },
  },
  {
    domains: ["163.com", "vip.163.com"],
    provider: "netease_163",
    displayLabel: "163 邮箱",
    sourceLabel: "已匹配网易 163 官方 IMAP/SMTP 参数",
    server: {
      imapHost: "imap.163.com",
      imapPort: 993,
      imapTls: "implicit",
      smtpHost: "smtp.163.com",
      smtpPort: 465,
      smtpTls: "implicit",
      smtpAuth: "login",
    },
  },
  {
    domains: ["126.com", "vip.126.com"],
    provider: "netease_126",
    displayLabel: "126 邮箱",
    sourceLabel: "已匹配网易 126 常见 IMAP/SMTP 参数",
    server: {
      imapHost: "imap.126.com",
      imapPort: 993,
      imapTls: "implicit",
      smtpHost: "smtp.126.com",
      smtpPort: 465,
      smtpTls: "implicit",
      smtpAuth: "login",
    },
  },
  {
    domains: ["qiye.163.com"],
    provider: "netease_enterprise",
    displayLabel: "网易企业邮",
    sourceLabel: "已匹配网易企业邮官方 IMAP/SMTP 参数",
    server: {
      imapHost: "imap.qiye.163.com",
      imapPort: 993,
      imapTls: "implicit",
      smtpHost: "smtp.qiye.163.com",
      smtpPort: 465,
      smtpTls: "implicit",
      smtpAuth: "login",
    },
  },
  {
    domains: ["wo.cn"],
    provider: "wo",
    displayLabel: "沃邮箱",
    sourceLabel: "已匹配联通沃邮箱官方 IMAP/SMTP 参数",
    server: {
      imapHost: "imap.wo.cn",
      imapPort: 993,
      imapTls: "implicit",
      smtpHost: "smtp.wo.cn",
      smtpPort: 465,
      smtpTls: "implicit",
      smtpAuth: "login",
    },
  },
  {
    domains: ["gmail.com", "googlemail.com"],
    provider: "google",
    displayLabel: "Gmail",
    sourceLabel: "已匹配 Gmail 官方 IMAP/SMTP 参数",
    server: {
      imapHost: "imap.gmail.com",
      imapPort: 993,
      imapTls: "implicit",
      smtpHost: "smtp.gmail.com",
      smtpPort: 465,
      smtpTls: "implicit",
      smtpAuth: "login",
    },
    hint: "Gmail 请使用开启两步验证后生成的 16 位应用专用密码（粘贴带空格会自动去除）。",
  },
  {
    domains: ["outlook.com", "hotmail.com", "live.com", "msn.com", "outlook.cn"],
    provider: "exchange",
    displayLabel: "Outlook 邮箱",
    sourceLabel: "已匹配 Microsoft 365 / Outlook 官方参数",
    server: {
      imapHost: "outlook.office365.com",
      imapPort: 993,
      imapTls: "implicit",
      smtpHost: "smtp.office365.com",
      smtpPort: 587,
      smtpTls: "starttls",
      smtpAuth: "login",
    },
    hint: "若账号已启用双重验证，请使用应用密码或确认组织是否允许 IMAP 客户端登录。",
  },
  {
    domains: ["icloud.com", "me.com", "mac.com"],
    provider: "generic",
    displayLabel: "iCloud 邮箱",
    sourceLabel: "已匹配 Apple iCloud 邮箱官方参数",
    server: {
      imapHost: "imap.mail.me.com",
      imapPort: 993,
      imapTls: "implicit",
      smtpHost: "smtp.mail.me.com",
      smtpPort: 587,
      smtpTls: "starttls",
      smtpAuth: "login",
    },
    hint: "iCloud 需使用 Apple 账号生成的「App 专用密码」，并非 Apple 账号登录密码。",
  },
  {
    domains: ["yahoo.com", "ymail.com"],
    provider: "generic",
    displayLabel: "Yahoo 邮箱",
    sourceLabel: "已匹配 Yahoo 邮箱官方参数",
    server: {
      imapHost: "imap.mail.yahoo.com",
      imapPort: 993,
      imapTls: "implicit",
      smtpHost: "smtp.mail.yahoo.com",
      smtpPort: 465,
      smtpTls: "implicit",
      smtpAuth: "login",
    },
    hint: "Yahoo 需在账号安全页生成「应用密码」后填入。",
  },
];

const DOMAIN_LOOKUP = new Map<string, DomainPresetEntry>();
for (const entry of DOMAIN_PRESETS) {
  for (const domain of entry.domains) {
    DOMAIN_LOOKUP.set(domain, entry);
  }
}

/** 提取邮箱域名（仅 `@` 之后的小写部分；格式不合法时返回空串）。 */
export function extractEmailDomain(email: string): string {
  const trimmed = email.trim().toLowerCase();
  const atIndex = trimmed.lastIndexOf("@");
  if (atIndex <= 0 || atIndex === trimmed.length - 1) return "";
  const domain = trimmed.slice(atIndex + 1).trim();
  if (!domain || /\s/.test(domain) || !domain.includes(".")) return "";
  return domain;
}

/** 仅用于诊断与界面脱敏展示：`alice@qq.com` → `***@qq.com`。 */
export function maskEmailAddress(email: string): string {
  const domain = extractEmailDomain(email);
  return domain ? `***@${domain}` : "***";
}

/**
 * 根据输入邮箱地址在本机离线匹配服务商预设。
 * 未识别域名返回 `matched: false`，由调用方引导至「高级设置」手动配置。
 */
export function matchProviderByEmail(email: string): EmailMatchResult {
  const domain = extractEmailDomain(email);
  if (!domain) {
    return {
      matched: false,
      domain: "",
      provider: "generic",
      displayLabel: "自定义邮箱",
      server: null,
      sourceLabel: "输入完整邮箱地址后将自动识别常用服务商",
    };
  }

  const matched = DOMAIN_LOOKUP.get(domain);
  if (!matched) {
    return {
      matched: false,
      domain,
      provider: "generic",
      displayLabel: "自定义邮箱",
      server: null,
      sourceLabel: `暂未识别 ${domain}，请前往「高级设置」手动填写服务器参数`,
    };
  }

  return {
    matched: true,
    domain,
    provider: matched.provider,
    displayLabel: matched.displayLabel,
    server: { ...matched.server },
    sourceLabel: matched.sourceLabel,
    hint: matched.hint,
  };
}

/**
 * 返回指定服务商与域名的「授权码在哪里？」3 步获取指南与官方安全入口。
 */
export function getAuthCodeGuide(provider: ProviderKind, domain?: string): AuthCodeGuide {
  const normalizedDomain = (domain ?? "").trim().toLowerCase();

  if (normalizedDomain === "exmail.qq.com") {
    return {
      title: "腾讯企业邮客户端专用密码获取步骤",
      secretLabel: "客户端专用密码",
      steps: [
        "打开腾讯企业邮网页版，进入「设置 → 邮箱绑定 / 安全设置」。",
        "确认已开启「IMAP/SMTP 服务」以及安全登录（如企业管理员开启了限制，请联系管理员放行）。",
        "生成并复制「客户端专用密码」，粘贴到本弹窗的密码框中。",
      ],
      officialUrl: "https://exmail.qq.com/",
      officialLinkLabel: "打开腾讯企业邮",
      note: "若未开启安全登录，部分企业邮可直接使用邮箱密码登录。",
    };
  }

  if (
    normalizedDomain === "icloud.com" ||
    normalizedDomain === "me.com" ||
    normalizedDomain === "mac.com"
  ) {
    return {
      title: "iCloud App 专用密码获取步骤",
      secretLabel: "App 专用密码",
      steps: [
        "使用 Apple 账号登录官方账号管理页面，进入「登录和安全」。",
        "确认已开启双重认证，然后点击「App 专用密码」并创建新密码。",
        "复制生成的密码（格式类似 xxxx-xxxx-xxxx-xxxx）填入本弹窗。",
      ],
      officialUrl: "https://account.apple.com/",
      officialLinkLabel: "打开 Apple 账号安全页",
    };
  }

  if (normalizedDomain === "yahoo.com" || normalizedDomain === "ymail.com") {
    return {
      title: "Yahoo 应用密码获取步骤",
      secretLabel: "应用密码",
      steps: [
        "打开 Yahoo 账号安全页面并完成身份验证。",
        "找到「生成应用密码」或「App Password」，为 Smail 创建一个新密码。",
        "复制生成的应用密码填入本弹窗（不是网页登录密码）。",
      ],
      officialUrl: "https://login.yahoo.com/account/security",
      officialLinkLabel: "打开 Yahoo 账号安全页",
    };
  }

  switch (provider) {
    case "tencent":
      return {
        title: "QQ 邮箱授权码获取步骤",
        secretLabel: "授权码",
        steps: [
          "登录 QQ 邮箱网页版，点击顶部「设置 → 账号与安全 → 安全设置」。",
          "找到「POP3/IMAP/SMTP/Exchange/CardDAV 服务」，开启「IMAP/SMTP 服务」。",
          "按提示完成短信验证后生成 16 位授权码，复制粘贴到本弹窗。",
        ],
        officialUrl: "https://mail.qq.com/",
        officialLinkLabel: "打开 QQ 邮箱网页版",
        note: "授权码只显示一次，如忘记可重新生成；请勿填入 QQ 登录密码。",
      };
    case "netease_163":
      return {
        title: "163 邮箱授权码获取步骤",
        secretLabel: "授权码",
        steps: [
          "登录 163 邮箱网页版，进入「设置 → POP3/SMTP/IMAP」。",
          "开启「IMAP/SMTP 服务」并完成绑定手机号验证。",
          "在「新增授权密码」中生成授权码，复制填入本弹窗。",
        ],
        officialUrl: "https://mail.163.com/",
        officialLinkLabel: "打开 163 邮箱网页版",
      };
    case "netease_126":
      return {
        title: "126 邮箱授权码获取步骤",
        secretLabel: "授权码",
        steps: [
          "登录 126 邮箱网页版，进入「设置 → POP3/SMTP/IMAP」。",
          "开启「IMAP/SMTP 服务」并按提示完成手机验证。",
          "点击「新增授权密码」生成客户端授权码，复制填入本弹窗。",
        ],
        officialUrl: "https://mail.126.com/",
        officialLinkLabel: "打开 126 邮箱网页版",
      };
    case "netease_enterprise":
      return {
        title: "网易企业邮授权码获取步骤",
        secretLabel: "授权码 / 客户端密码",
        steps: [
          "登录网易企业邮网页版，进入「设置 → 客户端设置」。",
          "确认「IMAP/SMTP 服务」已开启（如灰置请联系企业邮管理员开通）。",
          "若开启了客户端授权码，点击生成授权密码并粘贴到本弹窗。",
        ],
        officialUrl: "https://qiye.163.com/",
        officialLinkLabel: "打开网易企业邮",
      };
    case "google":
      return {
        title: "Gmail 应用专用密码获取步骤",
        secretLabel: "应用专用密码",
        steps: [
          "在 Google 账号安全页开启「两步验证」。",
          "打开「应用专用密码」页面，输入名称（例如 Smail）后点击创建。",
          "复制生成的 16 位密码填入本弹窗（带空格粘贴会自动去掉空格）。",
        ],
        officialUrl: "https://myaccount.google.com/apppasswords",
        officialLinkLabel: "打开 Google 应用专用密码页",
        note: "若当前网络无法直连 Gmail，可在「偏好设置 → 网络与代理」中为 Gmail 启用代理。",
      };
    case "exchange":
      return {
        title: "Outlook / Exchange 密码与 IMAP 检查步骤",
        secretLabel: "应用密码 / 登录密码",
        steps: [
          "登录 Microsoft 账号安全页，确认是否已开启双重验证。",
          "若已开启双重验证，在「其他安全选项 → 应用密码」创建专用密码。",
          "在 Outlook 网页版「设置 → 邮件 → 转发和 IMAP」中确认已允许设备使用 IMAP。",
        ],
        officialUrl: "https://account.microsoft.com/security",
        officialLinkLabel: "打开 Microsoft 账号安全页",
        note: "部分企业 Microsoft 365 组织禁止基础认证或 IMAP，如需协助可联系 IT 管理员。",
      };
    case "wo":
      return {
        title: "沃邮箱授权码获取步骤",
        secretLabel: "授权码",
        steps: [
          "登录沃邮箱网页版，打开「设置 → 客户端设置 / 账号安全」。",
          "开启「IMAP/SMTP 服务」选项。",
          "生成并复制客户端授权码（如未要求独立授权码，可使用客户端登录密码）。",
        ],
        officialUrl: "https://mail.wo.cn/",
        officialLinkLabel: "打开沃邮箱网页版",
      };
    case "generic":
    default:
      return {
        title: "企业 / 自建邮箱登录凭据说明",
        secretLabel: "授权码或客户端密码",
        steps: [
          "登录你的网页邮箱，在「设置 → 账号安全 / 客户端设置」中确认已开启 IMAP/SMTP。",
          "若服务商要求使用独立授权码或应用密码，请先生成后填入，不要直接用网页登录密码。",
          "在「高级设置」中核对 IMAP/SMTP 主机名、端口（常用 993/465/587）及加密方式。",
        ],
        officialUrl: "",
        officialLinkLabel: "",
      };
  }
}

/**
 * 将创建或连接失败归类，并给出不依赖 AI 的本地分步排查建议。
 */
export function classifySetupFailure(rawError: string): SetupFailureDiagnosis {
  const text = rawError.toLowerCase();

  const isAuthError =
    /(invalid credential|auth(?:entication)? failed|unauthorized|login failed|bad credential|wrong password|access denied|imap is disabled|not enabled for imap|app password|auth[- ]?code|\b535\b|\b534\b|\b530\b|授权码|密码错误|认证失败|登录失败|身份验证|未开启\s*imap|凭据)/.test(
      text,
    );
  if (isAuthError) {
    return {
      category: "auth_failed",
      title: "身份验证失败（授权码或 IMAP 权限）",
      summary: "邮箱服务器拒绝了登录，通常是使用了网页密码、授权码有误或未开启 IMAP 服务。",
      localSteps: [
        "确认填入的是邮箱「授权码 / 应用专用密码」，而非网页登录密码（可点击表单中「授权码在哪里？」查看步骤）。",
        "登录网页版邮箱，确认已开启「IMAP/SMTP 服务」并保存设置。",
        "检查授权码是否包含多余空格或复制不全（Gmail 16 位应用专用密码支持直接带空格粘贴）。",
        "若为企业邮或自建邮箱，请展开「高级设置」核对用户名是否需要填写完整邮箱地址。",
      ],
    };
  }

  const isTlsError =
    /(\btls\b|\bssl\b|handshake|certificate|\bx509\b|starttls|wrong version number|unknown ca|cert(?:ificate)? verify|证书|握手失败|加密方式|协议不匹配)/.test(
      text,
    );
  if (isTlsError) {
    return {
      category: "tls_error",
      title: "加密连接失败（TLS/端口不匹配）",
      summary: "与邮箱服务器建立安全连接时出错，常见于端口与加密方式组合不一致或系统证书异常。",
      localSteps: [
        "展开「高级设置」核对端口与加密方式：端口 993 / 465 应选「SSL/TLS」，端口 143 / 587 应选「STARTTLS」。",
        "检查本机系统日期与时间是否准确（时间偏差会导致 TLS 证书校验失败）。",
        "若处于公司内网或开启了抓包代理，请确认安全软件未拦截邮件端口的 SSL/TLS 证书。",
      ],
    };
  }

  const isTimeoutError =
    /(timeout|timed out|deadline|etimedout|econnrefused|connection refused|network unreachable|no route to host|dns|lookup|failed to resolve|connection reset|unexpected eof|broken pipe|proxy|超时|连接被拒绝|无法连接|网络不可达|域名解析|连接重置|代理)/.test(
      text,
    );
  if (isTimeoutError) {
    return {
      category: "timeout",
      title: "网络连接失败或超时",
      summary: "暂时无法连上邮箱服务器，可能是网络受限、代理未配置或服务器地址/端口错误。",
      localSteps: [
        "确认本机网络连接正常，且浏览器可以正常访问对应邮箱网页版。",
        "若是 Gmail、Outlook、Yahoo 等境外邮箱，请前往「偏好设置 → 网络与代理」为该服务商启用代理。",
        "展开「高级设置」确认 IMAP/SMTP 服务器主机名与端口未拼写错误（例如常见 993 / 465 / 587）。",
        "若使用公司或校园网络，请确认防火墙未拦截 993 / 465 / 587 邮件端口。",
      ],
    };
  }

  return {
    category: "unknown",
    title: "连接或创建未能完成",
    summary: "未能明确归类此错误，建议先按下列常见项目逐项检查。",
    localSteps: [
      "展开「高级设置」，对照邮箱官方帮助文档核对服务器地址、端口与加密方式。",
      "确认网页端已开启 IMAP/SMTP 服务，并重新核对授权码或应用专用密码。",
      "检查网络状态与代理设置（境外邮箱需确认代理连通）。",
      "若仍无法解决，可在启用 AI 助手后发送下方脱敏摘要获取进一步建议。",
    ],
  };
}

/**
 * 脱敏清洗错误文本：
 * - 主动抹除传入的敏感值（凭据/完整邮箱/用户名）；
 * - 正则抹除邮箱本地部分、授权码、令牌、API Key、认证命令与常见密码字段；
 * - 限制最大长度，避免将原始长日志送出本机。
 */
export function sanitizeErrorForDiagnostics(
  rawError: string,
  sensitiveValues: string[] = [],
): string {
  let result = rawError.trim();
  if (!result) return "未提供详细错误描述";

  const uniqueSecrets = Array.from(
    new Set(
      sensitiveValues
        .map((v) => v.trim())
        .filter((v) => v.length >= 3),
    ),
  ).sort((a, b) => b.length - a.length);

  for (const secret of uniqueSecrets) {
    const escaped = secret.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    result = result.replace(new RegExp(escaped, "gi"), "[已脱敏]");
    // Gmail 16 位密码用户可能带空格输入，同时去掉空格再兜底替换一次。
    const compact = secret.replace(/\s+/g, "");
    if (compact.length >= 4 && compact !== secret) {
      const compactEscaped = compact.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      result = result.replace(new RegExp(compactEscaped, "gi"), "[已脱敏]");
    }
  }

  // 邮箱地址仅保留域名，绝不保留 @ 之前的本地用户名。
  result = result.replace(/[a-zA-Z0-9._%+-]+@([a-zA-Z0-9.-]+)/g, "***@$1");
  // 常见 Authorization 请求头与认证指令。
  result = result.replace(/(authorization\s*:\s*(?:basic|bearer)\s+)[^\s,;'"}\]]+/gi, "$1[已脱敏]");
  result = result.replace(/\b(?:LOGIN|PASS|AUTHENTICATE\s+\w+)\s+[^\r\n]+/gi, "[已脱敏认证指令]");
  // 常见 key=value 敏感字段。
  result = result.replace(
    /\b(password|passwd|pwd|pass|token|secret|auth[_-]?code|authorization|bearer|api[_-]?key|credential|cookie)\s*[:=]\s*([^\s,;'"}\]]+)/gi,
    "$1=[已脱敏]",
  );
  // 16 位分组应用专用密码（如 abcd efgh ijkl mnop）。
  result = result.replace(/\b[a-z0-9]{4}(?:\s+[a-z0-9]{4}){3}\b/gi, "[已脱敏授权码]");
  // JWT 或常见 API Key 前缀令牌。
  result = result.replace(
    /\b[A-Za-z0-9_-]{24,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{10,}\b/g,
    "[已脱敏令牌]",
  );
  result = result.replace(/\b(?:sk|pk|ghp|gho|xoxb|AIza)[-_A-Za-z0-9]{12,}\b/g, "[已脱敏令牌]");

  result = result.replace(/\s+/g, " ").trim();
  if (result.length > 240) {
    result = `${result.slice(0, 240)}…`;
  }
  return result || "未提供详细错误描述";
}

/**
 * 构造白名单脱敏诊断对象（唯一允许发往 AI 求助的结构）。
 * 不含密码、授权码、令牌、用户名、完整邮箱地址、原始长日志或任何邮件内容。
 */
export function buildSanitizedTroubleshootPayload(
  input: TroubleshootInput,
): SanitizedTroubleshootPayload {
  const diagnosis = classifySetupFailure(input.rawError);
  const domainOnly = extractEmailDomain(input.email) || "unknown";
  const sensitiveList: string[] = [];
  if (input.credential) sensitiveList.push(input.credential);
  if (input.email) sensitiveList.push(input.email);
  if (input.username && !input.username.includes("@")) {
    sensitiveList.push(input.username);
  }
  const emailLocal = input.email.includes("@") ? input.email.split("@")[0] ?? "" : "";
  if (emailLocal.length >= 4) {
    sensitiveList.push(emailLocal);
  }

  return {
    providerLabel: input.providerLabel,
    domainOnly,
    failedStep: input.failedStep,
    errorCategory: diagnosis.category,
    sanitizedError: sanitizeErrorForDiagnostics(input.rawError, sensitiveList),
    imapPort: input.imapPort,
    imapTls: input.imapTls,
    smtpPort: input.smtpPort,
    smtpTls: input.smtpTls,
  };
}

/** 将白名单脱敏诊断载荷格式化为发给 AI 的简洁提示词。 */
export function formatTroubleshootPrompt(payload: SanitizedTroubleshootPayload): string {
  return [
    "用户正在桌面邮件客户端 Smail 中添加邮箱账号，遇到以下连接或配置问题。",
    "以下是已脱敏的白名单诊断摘要（不包含任何密码、授权码、令牌、完整邮箱地址或邮件正文）：",
    `- 服务商类型：${payload.providerLabel}`,
    `- 邮箱域名：${payload.domainOnly}`,
    `- 失败步骤：${payload.failedStep}`,
    `- 错误类别：${payload.errorCategory}`,
    `- 脱敏错误摘要：${payload.sanitizedError}`,
    `- IMAP 端口与加密：${payload.imapPort} / ${payload.imapTls}`,
    `- SMTP 端口与加密：${payload.smtpPort} / ${payload.smtpTls}`,
    "请用简洁的中文分条给出最可能的原因和可执行排查步骤，切勿要求用户向你粘贴密码、授权码或完整邮箱地址。",
  ].join("\n");
}
