import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ChevronDown, Search, SlidersHorizontal, X } from "lucide-react";
import { avatarHue, avatarInitial } from "../avatar";
import { formatRowTime } from "../time";
import type { SearchHit } from "./HeaderSearch";

interface Props {
  /** 点开一条命中（由 App 切到对应文件夹并打开那封邮件）。 */
  onOpen: (hit: SearchHit) => void;
  /** 关掉搜索页，回到列表。 */
  onClose: () => void;
  onError: (message: string) => void;
}

/**
 * 移动端的全屏搜索页（参考设计第 4 张：顶部搜索框 → 筛选行 → 结果列表）。
 *
 * 搜的是**本地缓存**（SQLite FTS5）——和桌面顶栏的 HeaderSearch 同一条
 * `search_messages` 命令。桌面是下拉结果，手机上是整页（屏幕小，下拉会
 * 把结果挤成一条缝）。
 */
export default function MobileSearch({ onOpen, onClose, onError }: Props) {
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [searching, setSearching] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const run = async (text: string) => {
    const trimmed = text.trim();
    if (trimmed === "") {
      setHits(null);
      return;
    }
    setSearching(true);
    try {
      setHits(await invoke<SearchHit[]>("search_messages", { query: trimmed, limit: 50 }));
    } catch (error) {
      setHits(null);
      onError(String(error));
    } finally {
      setSearching(false);
    }
  };

  // 输入停顿 300ms 再搜（与桌面搜索同款防抖）。
  useEffect(() => {
    if (query.trim() === "") {
      setHits(null);
      return;
    }
    const timer = window.setTimeout(() => void run(query), 300);
    return () => window.clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  return (
    <div className="mob-search" data-testid="mobile-search">
      <form
        className="mob-searchbar"
        role="search"
        onSubmit={(event) => {
          event.preventDefault();
          void run(query);
        }}
      >
        <Search size={18} strokeWidth={2} aria-hidden="true" />
        <input
          ref={inputRef}
          type="search"
          value={query}
          placeholder="搜索邮件"
          aria-label="搜索邮件"
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") onClose();
          }}
        />
        {query !== "" && (
          <button
            type="button"
            className="mob-search-clear"
            aria-label="清空搜索"
            onClick={() => setQuery("")}
          >
            <X size={12} strokeWidth={2.4} />
          </button>
        )}
        <button type="button" className="mob-search-cancel" aria-label="取消搜索" onClick={onClose}>
          <X size={18} strokeWidth={2.2} />
        </button>
      </form>

      <div className="mob-filterbar">
        <span className="mob-mailbox">
          全部邮箱
          <ChevronDown size={14} strokeWidth={2.2} aria-hidden="true" />
        </span>
        <span className="mob-filter">
          <SlidersHorizontal size={14} strokeWidth={2} aria-hidden="true" />
          筛选
        </span>
      </div>

      <div className="mob-search-results">
        {searching && <p className="mob-search-hint">搜索中…</p>}
        {!searching && hits !== null && hits.length === 0 && (
          <p className="mob-search-hint">没找到（只搜已经同步到本地的邮件）。</p>
        )}
        {!searching &&
          hits !== null &&
          hits.map((hit) => (
            <button
              key={hit.messageId}
              type="button"
              className="mob-srow"
              data-testid="search-result"
              onClick={() => onOpen(hit)}
            >
              <span className="row-avatar" data-hue={avatarHue(hit.from)} aria-hidden="true">
                {avatarInitial(hit.from)}
              </span>
              <span className="mob-srow-main">
                <span className="mob-srow-top">
                  <span className="mob-srow-from">{hit.from || "（未知发件人）"}</span>
                  <span className="mob-srow-date">{formatRowTime(hit.dateSent)}</span>
                </span>
                <span className="mob-srow-subject">{hit.subject || "（无主题）"}</span>
                <span className="mob-srow-snippet">
                  <Snippet text={hit.snippet} />
                </span>
              </span>
            </button>
          ))}
      </div>
    </div>
  );
}

/** 命中片段：后端用 `**` 包住命中词，这里奇数段加粗高亮。 */
function Snippet({ text }: { text: string }) {
  const parts = text.split("**");
  return (
    <>
      {parts.map((part, index) =>
        index % 2 === 1 ? <mark key={index}>{part}</mark> : <span key={index}>{part}</span>,
      )}
    </>
  );
}
