import { invoke } from "@tauri-apps/api/core";

/**
 * 发件人头像的小工具：色相档位 + 首字母 + 品牌域名 Logo 本地缓存与开关。
 *
 * 色相按地址哈希取（同一发件人永远同色）——色板见 tokens.css 的 `--avatar-1..12`
 * （固定明度+彩度，只转色相，色弱用户也能靠明度区分）。
 */
export const AVATAR_HUES = 12;

const DOMAIN_AVATAR_KEY = "smail.avatar.domainLogo";
const DOMAIN_AVATAR_EVENT = "smail:domain-avatar-setting";

/** 客户端内存缓存上限（防止浏览数百域名后 Base64 数据 URI 无限占用内存）。 */
const MAX_CLIENT_AVATAR_CACHE = 200;

/** 客户端内存缓存：`domain -> data:image/... | null`（与后端磁盘缓存配合，避免列表虚拟滚动反复 IPC）。 */
const clientCache = new Map<string, string | null>();
const inflight = new Map<string, Promise<string | null>>();

function setBoundedClientCache(domain: string, value: string | null): void {
  if (clientCache.has(domain)) {
    clientCache.delete(domain);
  } else if (clientCache.size >= MAX_CLIENT_AVATAR_CACHE) {
    const oldest = clientCache.keys().next().value;
    if (oldest !== undefined) clientCache.delete(oldest);
  }
  clientCache.set(domain, value);
}

export function avatarHue(address: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < address.length; i += 1) {
    hash ^= address.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return (hash % AVATAR_HUES) + 1;
}

/** 头像上的那个字母：取名字（或邮箱）的第一个字符。 */
export function avatarInitial(text: string): string {
  return (text.trim().charAt(0) || "?").toUpperCase();
}

/** 是否启用「自动获取发件人品牌域名 Logo」（默认开启）。 */
export function isDomainAvatarEnabled(): boolean {
  try {
    const raw = window.localStorage.getItem(DOMAIN_AVATAR_KEY);
    if (raw === null) return true;
    return raw !== "false" && raw !== "0";
  } catch {
    return true;
  }
}

/** 保存「自动获取发件人品牌域名 Logo」开关状态并通知所有头像组件刷新。 */
export function setDomainAvatarEnabled(enabled: boolean): void {
  try {
    window.localStorage.setItem(DOMAIN_AVATAR_KEY, enabled ? "true" : "false");
  } catch {
    // localStorage 不可用时忽略
  }
  window.dispatchEvent(new Event(DOMAIN_AVATAR_EVENT));
}

/** 订阅品牌域名 Logo 开关变化。 */
export function subscribeDomainAvatarSetting(listener: (enabled: boolean) => void): () => void {
  const onChange = () => listener(isDomainAvatarEnabled());
  window.addEventListener(DOMAIN_AVATAR_EVENT, onChange);
  return () => window.removeEventListener(DOMAIN_AVATAR_EVENT, onChange);
}

/** 从邮箱地址提取可用于查询品牌 Logo 的域名；测试/本地/无效域名直接返回 null 跳过 IPC。 */
export function extractEmailDomain(raw: string): string | null {
  const cleaned = raw.trim().replace(/^[<"']+|[>"']+$/g, "");
  const at = cleaned.lastIndexOf("@");
  if (at < 0) return null;
  const host = cleaned.slice(at + 1).trim().replace(/\.+$/, "").toLowerCase();
  if (!host || !host.includes(".") || host.length > 128) return null;
  if (!/^[a-z0-9.-]+$/.test(host)) return null;
  if (
    host === "localhost" ||
    host.endsWith(".local") ||
    host.endsWith(".invalid") ||
    host.endsWith(".internal") ||
    host.endsWith(".test") ||
    host === "example.com" ||
    host.endsWith(".example.com") ||
    host === "example.org" ||
    host.endsWith(".example.org") ||
    host === "example.net" ||
    host.endsWith(".example.net") ||
    /^\d+\.\d+\.\d+\.\d+$/.test(host)
  ) {
    return null;
  }
  return host;
}

/** 读取同步内存缓存（未命中返回 `undefined`，已确认无图标返回 `null`）。 */
export function peekClientDomainAvatar(domain: string): string | null | undefined {
  return clientCache.get(domain);
}

/** 清空前端内存头像缓存（在用户点击「清除本地图标缓存」或测试重置时调用）。 */
export function clearClientAvatarCache(): void {
  clientCache.clear();
  inflight.clear();
}

/** 请求指定域名的品牌 Logo（自动合并并发请求并缓存结果；任何错误静默回退 `null`）。 */
export function requestDomainAvatar(domain: string): Promise<string | null> {
  if (clientCache.has(domain)) {
    return Promise.resolve(clientCache.get(domain) ?? null);
  }
  const existing = inflight.get(domain);
  if (existing) return existing;

  const task = invoke<string | null>("get_domain_avatar", { domain })
    .then((res) => {
      const value = typeof res === "string" && res.startsWith("data:image/") ? res : null;
      setBoundedClientCache(domain, value);
      return value;
    })
    .catch(() => {
      clientCache.set(domain, null);
      return null;
    })
    .finally(() => {
      inflight.delete(domain);
    });

  inflight.set(domain, task);
  return task;
}
