import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Search, X } from "./icons";
import { getResolvedLocale, subscribeAppearance } from "../appearance";
import { getSearchCopy } from "../i18n";
import { getSearchShortcutKeycap } from "../shortcutsPlatform";

/** 一条搜索命中（与后端 `SearchHitDto` 一一对应）。 */
export interface SearchHit {
  messageId: string;
  accountId: string;
  folderId: string;
  uid: number;
  subject: string;
  from: string;
  dateSent: number | null;
  snippet: string;
}

interface Props {
  onOpen: (hit: SearchHit) => void;
  onError: (message: string) => void;
}

/**
 * 列表头内嵌搜索（SQLite FTS5 本地缓存检索）。
 *
 * 支持 350ms 防抖、点击命中、`↑` / `↓` / `Enter` / `Esc` 键盘操作。
 */
export default function HeaderSearch({ onOpen, onError }: Props) {
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [locale, setLocale] = useState(() => getResolvedLocale());
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => subscribeAppearance(() => setLocale(getResolvedLocale())), []);
  const copy = getSearchCopy(locale);
  const keycap = getSearchShortcutKeycap();

  const run = async (text: string) => {
    const trimmed = text.trim();
    if (trimmed === "") {
      setHits(null);
      setOpen(false);
      setActiveIndex(-1);
      return;
    }
    setSearching(true);
    setOpen(true);
    setActiveIndex(-1);
    try {
      setHits(await invoke<SearchHit[]>("search_messages", { query: trimmed, limit: 50 }));
    } catch (error) {
      setHits(null);
      onError(String(error));
    } finally {
      setSearching(false);
    }
  };

  useEffect(() => {
    if (query.trim() === "") {
      setHits(null);
      setOpen(false);
      setActiveIndex(-1);
      return;
    }
    const timer = window.setTimeout(() => void run(query), 350);
    return () => window.clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [open]);

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape") {
      setOpen(false);
      setActiveIndex(-1);
      return;
    }
    if (!open || !hits || hits.length === 0) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActiveIndex((prev) => (prev + 1) % hits.length);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveIndex((prev) => (prev <= 0 ? hits.length - 1 : prev - 1));
    } else if (event.key === "Enter" && activeIndex >= 0 && hits[activeIndex]) {
      event.preventDefault();
      onOpen(hits[activeIndex]!);
      setOpen(false);
      setActiveIndex(-1);
    }
  };

  return (
    <div className="topbar-search" ref={rootRef}>
      <form
        className="topbar-search-form"
        role="search"
        onSubmit={(event) => {
          event.preventDefault();
          void run(query);
        }}
      >
        <Search size={15} strokeWidth={2} aria-hidden="true" />
        <input
          type="search"
          value={query}
          placeholder={copy.placeholder}
          aria-label={copy.placeholder}
          onChange={(event) => setQuery(event.target.value)}
          onFocus={() => {
            if (hits !== null) setOpen(true);
          }}
          onKeyDown={handleKeyDown}
        />
        {query === "" && <kbd className="search-keycap">{keycap}</kbd>}
        {query !== "" && (
          <button
            type="button"
            className="topbar-search-clear"
            aria-label={copy.clearLabel}
            onClick={() => {
              setQuery("");
              setHits(null);
              setOpen(false);
              setActiveIndex(-1);
            }}
          >
            <X size={13} strokeWidth={2} />
          </button>
        )}
      </form>

      {open && (
        <div className="search-dropdown" data-testid="search-dropdown">
          {searching && <p className="search-dropdown-hint">{copy.searching}</p>}
          {!searching && hits !== null && hits.length === 0 && (
            <p className="search-dropdown-hint">{copy.empty}</p>
          )}
          {!searching && hits !== null && hits.length > 0 && (
            <ul className="search-dropdown-list" role="listbox">
              {hits.map((hit, index) => (
                <li key={hit.messageId}>
                  <button
                    type="button"
                    className={
                      index === activeIndex ? "search-hit search-hit-active" : "search-hit"
                    }
                    data-testid="search-result"
                    onMouseEnter={() => setActiveIndex(index)}
                    onClick={() => {
                      onOpen(hit);
                      setOpen(false);
                      setActiveIndex(-1);
                    }}
                  >
                    <span className="search-hit-top">
                      <span className="search-hit-from">{hit.from || "（未知发件人）"}</span>
                      <span className="search-hit-date">{formatHitDate(hit.dateSent)}</span>
                    </span>
                    <span className="search-hit-subject">{hit.subject || "（无主题）"}</span>
                    <Snippet text={hit.snippet} />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

/** 命中片段：后端用 `**` 包住命中词，这里奇数段高亮。 */
function Snippet({ text }: { text: string }) {
  const parts = text.split("**");
  return (
    <span className="search-hit-snippet">
      {parts.map((part, index) =>
        index % 2 === 1 ? <mark key={index}>{part}</mark> : <span key={index}>{part}</span>,
      )}
    </span>
  );
}

function formatHitDate(ms: number | null): string {
  if (ms === null) return "";
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return "";
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
    d.getDate(),
  ).padStart(2, "0")}`;
}
