import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Check,
  Globe,
  PlugZap,
  Save,
  ShieldCheck,
} from "./icons";
import { dismissToast, showToast } from "../toast";
import type {
  ProviderKind,
  ProxyRouteMode,
  ProxyScheme,
  ProxySettings,
  ProxyTestResult,
} from "../types";
import { PROVIDER_LABELS } from "../types";

const DEFAULT_SETTINGS: ProxySettings = {
  mode: "off",
  scheme: "socks5",
  host: "",
  port: 7890,
  username: null,
  password: null,
  providers: ["google", "exchange"],
};

const PROVIDER_ORDER: ProviderKind[] = [
  "google",
  "exchange",
  "netease_163",
  "tencent",
  "netease_126",
  "wo",
  "netease_enterprise",
  "generic",
];

const SCHEME_HINTS: Record<ProxyScheme, string> = {
  socks5: "本地或私网代理推荐（如 Clash / SSH 隧道），域名由代理端解析，防 DNS 污染。",
  https: "公网跳板机推荐，客户端到代理之间全程 TLS 加密，地址请填与证书匹配的域名。",
  http: "标准 HTTP CONNECT 隧道，适合局域网或内网代理。",
};

const ROUTE_MODES: Array<{
  id: ProxyRouteMode;
  title: string;
  desc: string;
}> = [
  {
    id: "off",
    title: "不使用代理",
    desc: "所有邮箱直连",
  },
  {
    id: "selected_providers",
    title: "按邮箱类型代理",
    desc: "仅勾选的邮箱走代理",
  },
  {
    id: "all",
    title: "全部邮箱走代理",
    desc: "所有收发连接均经代理",
  },
];

interface Props {
  onStatusChange?: (active: boolean) => void;
}

/**
 * 网络与代理设置面板（SOCKS5 / HTTP CONNECT + 按邮箱类型/全局分流 + 连通性测试）。
 */
export default function ProxyPanel({ onStatusChange }: Props = {}) {
  const [settings, setSettings] = useState<ProxySettings>(DEFAULT_SETTINGS);
  const [savedMode, setSavedMode] = useState<ProxyRouteMode>("off");
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const setMessage = (next: { kind: "ok" | "err"; text: string } | null) => {
    if (next) {
      showToast({
        kind: next.kind === "ok" ? "ok" : "error",
        text: next.text,
        id: "proxy-message",
        testId: "proxy-message",
      });
    } else {
      dismissToast("proxy-message");
    }
  };

  useEffect(() => {
    let disposed = false;
    void invoke<ProxySettings>("get_proxy_settings")
      .then((res) => {
        if (disposed || !res) return;
        setSettings(res);
        setSavedMode(res.mode);
        setLoaded(true);
        onStatusChange?.(res.mode !== "off");
      })
      .catch(() => {
        if (!disposed) setLoaded(true);
      });
    return () => {
      disposed = true;
    };
  }, [onStatusChange]);

  const toggleProvider = (provider: ProviderKind) => {
    setSettings((prev) => {
      const exists = prev.providers.includes(provider);
      const next = exists
        ? prev.providers.filter((item) => item !== provider)
        : [...prev.providers, provider];
      return { ...prev, providers: next };
    });
  };

  const payload = (): ProxySettings => ({
    mode: settings.mode,
    scheme: settings.scheme,
    host: settings.host.trim(),
    port: Number(settings.port) || 0,
    username: settings.username?.trim() ? settings.username.trim() : null,
    password: settings.password ? settings.password : null,
    providers: settings.providers,
  });

  const handleSave = async () => {
    setSaving(true);
    setMessage(null);
    try {
      const saved = await invoke<ProxySettings>("save_proxy_settings", {
        settings: payload(),
      });
      setSettings(saved);
      setSavedMode(saved.mode);
      onStatusChange?.(saved.mode !== "off");
      setMessage({
        kind: "ok",
        text:
          saved.mode === "off"
            ? "已关闭代理，后续收发连接将直接连接服务器。"
            : saved.mode === "all"
              ? `已保存：全部邮箱将通过 ${saved.scheme.toUpperCase()} ${saved.host}:${saved.port} 连接。`
              : `已保存：${saved.providers.map((p) => PROVIDER_LABELS[p] ?? p).join("、")} 将通过 ${saved.scheme.toUpperCase()} ${saved.host}:${saved.port} 连接，其余邮箱直连。`,
      });
    } catch (e) {
      setMessage({ kind: "err", text: String(e) });
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async () => {
    setTesting(true);
    setMessage(null);
    try {
      const res = await invoke<ProxyTestResult>("test_proxy_connection", {
        settings: payload(),
      });
      setMessage({ kind: "ok", text: res.message });
    } catch (e) {
      setMessage({ kind: "err", text: String(e) });
    } finally {
      setTesting(false);
    }
  };

  const isActive = settings.mode !== "off";
  const canTest =
    !testing &&
    !saving &&
    settings.host.trim() !== "" &&
    Number(settings.port) >= 1 &&
    Number(settings.port) <= 65535;

  const statusText =
    settings.mode === "off"
      ? "直连（未启用）"
      : settings.mode === "all"
        ? "全部邮箱走代理"
        : `按类型代理（${settings.providers.length} 类）`;

  return (
    <div className="settings-stack" data-testid="proxy-panel">
      {/* 顶部概览与当前状态 */}
      <section className="settings-group">
        <div className="vault-hero">
          <span
            className={
              isActive
                ? "settings-row-icon settings-row-icon-ok vault-hero-icon"
                : "settings-row-icon settings-row-icon-brand vault-hero-icon"
            }
            aria-hidden="true"
          >
            {isActive ? (
              <ShieldCheck size={18} strokeWidth={1.9} />
            ) : (
              <Globe size={18} strokeWidth={1.9} />
            )}
          </span>
          <div className="vault-hero-copy">
            <div className="vault-hero-title-row">
              <h3 className="vault-hero-title">邮件收发代理</h3>
              <span
                className={
                  isActive
                    ? "settings-pill settings-pill-ok"
                    : "settings-pill settings-pill-neutral"
                }
                data-testid="proxy-status-pill"
              >
                {statusText}
              </span>
            </div>
            <p className="vault-hero-desc">
              支持 SOCKS5、HTTP 与 HTTPS（TLS 加密）隧道代理，邮件正文仍在本地与目标服务器端到端 TLS 校验，保存后立即生效。
            </p>
          </div>
        </div>
      </section>

      <form
        className="settings-stack"
        onSubmit={(e) => {
          e.preventDefault();
          void handleSave();
        }}
      >
        {/* 分组一：分流模式 */}
        <div className="settings-block">
          <h4 className="settings-group-label">代理范围</h4>
          <section className="settings-group vault-section-pad">
            <div className="proxy-mode-grid" role="radiogroup" aria-label="代理范围">
              {ROUTE_MODES.map((option) => {
                const active = settings.mode === option.id;
                return (
                  <button
                    key={option.id}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    className={
                      active ? "proxy-mode-card proxy-mode-card-active" : "proxy-mode-card"
                    }
                    onClick={() =>
                      setSettings((prev) => ({
                        ...prev,
                        mode: option.id,
                      }))
                    }
                  >
                    <span className="proxy-mode-title">{option.title}</span>
                    <span className="proxy-mode-desc">{option.desc}</span>
                  </button>
                );
              })}
            </div>

            {settings.mode === "selected_providers" && (
              <div className="proxy-providers-block" data-testid="proxy-provider-picker">
                <p className="proxy-providers-hint">
                  勾选需要走代理的邮箱类型，未勾选的邮箱将继续直连：
                </p>
                <div className="proxy-provider-chips" role="group" aria-label="走代理的邮箱类型">
                  {PROVIDER_ORDER.map((provider) => {
                    const selected = settings.providers.includes(provider);
                    return (
                      <button
                        key={provider}
                        type="button"
                        aria-pressed={selected}
                        className={selected ? "proxy-chip proxy-chip-active" : "proxy-chip"}
                        onClick={() => toggleProvider(provider)}
                      >
                        {selected && <Check size={12} strokeWidth={2.6} aria-hidden="true" />}
                        <span>{PROVIDER_LABELS[provider]}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </section>
        </div>

        {/* 分组二：代理服务器参数（仅启用代理时展示） */}
        {isActive && (
          <div className="settings-block" data-testid="proxy-server-section">
            <h4 className="settings-group-label">代理服务器</h4>
            <section className="settings-group vault-section-pad">
              <div className="vault-form-grid">
                <label className="field">
                  <span>代理协议</span>
                  <select
                    value={settings.scheme}
                    onChange={(e) =>
                      setSettings((prev) => ({
                        ...prev,
                        scheme: e.target.value as ProxyScheme,
                      }))
                    }
                  >
                    <option value="socks5">SOCKS5</option>
                    <option value="https">HTTPS（TLS 加密）</option>
                    <option value="http">HTTP</option>
                  </select>
                </label>

                <label className="field">
                  <span>端口</span>
                  <input
                    type="number"
                    className="vault-mono-input"
                    min={1}
                    max={65535}
                    value={settings.port || ""}
                    onChange={(e) =>
                      setSettings((prev) => ({
                        ...prev,
                        port: Number(e.target.value),
                      }))
                    }
                    placeholder="7890"
                  />
                </label>

                <label className="field proxy-field-full">
                  <span>服务器地址</span>
                  <input
                    type="text"
                    className="vault-mono-input"
                    value={settings.host}
                    onChange={(e) =>
                      setSettings((prev) => ({
                        ...prev,
                        host: e.target.value,
                      }))
                    }
                    placeholder={
                      settings.scheme === "https"
                        ? "proxy.example.com（需与证书域名一致）"
                        : "127.0.0.1"
                    }
                    spellCheck={false}
                  />
                </label>

                <label className="field">
                  <span>用户名（可选）</span>
                  <input
                    type="text"
                    value={settings.username ?? ""}
                    onChange={(e) =>
                      setSettings((prev) => ({
                        ...prev,
                        username: e.target.value || null,
                      }))
                    }
                    placeholder="无认证可留空"
                    autoComplete="off"
                    spellCheck={false}
                  />
                </label>

                <label className="field">
                  <span>密码（可选）</span>
                  <input
                    type="password"
                    value={settings.password ?? ""}
                    onChange={(e) =>
                      setSettings((prev) => ({
                        ...prev,
                        password: e.target.value || null,
                      }))
                    }
                    placeholder="无认证可留空"
                    autoComplete="off"
                    spellCheck={false}
                  />
                </label>
              </div>
              <p className="proxy-scheme-note">{SCHEME_HINTS[settings.scheme]}</p>
            </section>
          </div>
        )}

        {/* 底部操作条（直连且已保存时收起，减少冗余控件） */}
        {(isActive || savedMode !== "off") && (
          <div className="vault-actions" data-testid="proxy-actions">
            <button type="submit" className="btn-primary" disabled={!loaded || saving || testing}>
              <Save size={15} strokeWidth={1.9} aria-hidden="true" />
              {saving ? "保存中…" : "保存代理设置"}
            </button>
            {isActive && (
              <button
                type="button"
                className="vault-secondary-btn"
                disabled={!canTest}
                onClick={() => void handleTest()}
              >
                <PlugZap size={15} strokeWidth={1.9} aria-hidden="true" />
                {testing ? "测试中…" : "测试连通性"}
              </button>
            )}
          </div>
        )}
      </form>
    </div>
  );
}
