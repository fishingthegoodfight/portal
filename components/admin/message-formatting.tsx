"use client";

import { useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { Bold, Heading, Italic, Link, List, ListOrdered, Underline } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

type Change = (value: string, selStart: number, selEnd: number) => void;

/** Wraps the selection in a mark (**, *, __), or takes it off if it's
 * already there. With nothing selected, puts in the marks around a word to
 * type over. */
function toggleWrap(value: string, start: number, end: number, mark: string, placeholder: string, change: Change) {
  const before = value.slice(0, start);
  const after = value.slice(end);
  if (before.endsWith(mark) && after.startsWith(mark)) {
    change(before.slice(0, -mark.length) + value.slice(start, end) + after.slice(mark.length), start - mark.length, end - mark.length);
    return;
  }
  const sel = value.slice(start, end);
  if (sel.length > mark.length * 2 && sel.startsWith(mark) && sel.endsWith(mark)) {
    const inner = sel.slice(mark.length, -mark.length);
    change(before + inner + after, start, start + inner.length);
    return;
  }
  // Marks go around the words, not the spaces either side of them.
  const lead = sel.length - sel.trimStart().length;
  const trail = sel.length - sel.trimEnd().length;
  const words = sel.trim() || placeholder;
  const s = start + lead;
  change(
    value.slice(0, s) + mark + words + mark + value.slice(end - trail),
    s + mark.length,
    s + mark.length + words.length,
  );
}

const LINE_KINDS = {
  bullet: { test: /^\s*[-*•]\s+/, make: () => "- " },
  numbered: { test: /^\s*\d{1,3}[.)]\s+/, make: (i: number) => `${i + 1}. ` },
  heading: { test: /^#{1,3}\s+/, make: () => "# " },
} as const;
type LineKind = keyof typeof LINE_KINDS;
const ANY_PREFIX = /^(\s*[-*•]\s+|\s*\d{1,3}[.)]\s+|#{1,3}\s+)/;

/** Starts each selected line with "- ", "1. " or "# ", or takes it off if
 * every line already has it. */
function toggleLines(value: string, start: number, end: number, kind: LineKind, change: Change) {
  const from = value.lastIndexOf("\n", start - 1) + 1;
  const nl = value.indexOf("\n", end > start && value[end - 1] === "\n" ? end - 1 : end);
  const to = nl === -1 ? value.length : nl;
  const lines = value.slice(from, to).split("\n");
  const { test, make } = LINE_KINDS[kind];
  const all = lines.every((l) => test.test(l) || l.trim() === "");
  let n = 0;
  const next = lines
    .map((l) => {
      if (all) return l.replace(test, "");
      if (l.trim() === "") return l;
      return make(n++) + l.replace(ANY_PREFIX, "");
    })
    .join("\n");
  const block = value.slice(from, to);
  change(value.slice(0, from) + next + value.slice(to), from, to + next.length - block.length);
}

function ToolButton({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className="h-8 w-8 p-0"
      title={label}
      aria-label={label}
      // Keep the textarea's selection: clicking a button would otherwise take focus first.
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
    >
      {children}
    </Button>
  );
}

/** Bold, italic, underline, links, lists and headings for a message
 * textarea, written as the marks the email is built from: the toolbar to
 * show above it, and the keyboard shortcuts to give it. Texts can't be
 * formatted, so they only get links and lists (which read fine as text). */
export function useMessageFormatting({
  textareaRef,
  value,
  onChange,
  textOnly,
}: {
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  value: string;
  onChange: (value: string) => void;
  textOnly: boolean;
}) {
  const [link, setLink] = useState<{ start: number; end: number; words: string; url: string } | null>(null);

  const change: Change = (next, selStart, selEnd) => {
    onChange(next);
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      el?.focus();
      el?.setSelectionRange(selStart, selEnd);
    });
  };

  const selection = () => {
    const el = textareaRef.current;
    return { start: el?.selectionStart ?? value.length, end: el?.selectionEnd ?? value.length };
  };

  const wrap = (mark: string, placeholder: string) => {
    const { start, end } = selection();
    toggleWrap(value, start, end, mark, placeholder, change);
  };
  const lines = (kind: LineKind) => {
    const { start, end } = selection();
    toggleLines(value, start, end, kind, change);
  };
  const openLink = () => {
    const { start, end } = selection();
    const sel = value.slice(start, end);
    const isUrl = /^(https?:\/\/|mailto:|\{[a-z_]+\}$)/.test(sel.trim());
    setLink({ start, end, words: isUrl ? "" : sel.trim(), url: isUrl ? sel.trim() : "" });
  };

  const linkUrl = (raw: string): string | null => {
    const u = raw.trim();
    if (/^\{[a-z_]+\}$/.test(u) || /^(https?:\/\/|mailto:)\S+$/.test(u)) return u;
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(u)) return `mailto:${u}`;
    if (/^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(u)) return `https://${u}`;
    return null;
  };
  const url = link ? linkUrl(link.url) : null;
  const addLink = () => {
    if (!link || !url) return;
    const words = link.words.trim() || url.replace(/^mailto:/, "");
    const md = `[${words}](${url})`;
    setLink(null);
    change(value.slice(0, link.start) + md + value.slice(link.end), link.start + md.length, link.start + md.length);
  };

  /** Ctrl/⌘ + B, I, U and K in the message box. */
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
    const k = e.key.toLowerCase();
    if (k === "k") {
      e.preventDefault();
      openLink();
    } else if (!textOnly && (k === "b" || k === "i" || k === "u")) {
      e.preventDefault();
      if (k === "b") wrap("**", "bold words");
      else if (k === "i") wrap("*", "italic words");
      else wrap("__", "underlined words");
    }
  };

  const toolbar = (
    <div className="flex flex-col gap-2">
      <div role="toolbar" aria-label="Formatting" className="flex flex-wrap items-center gap-0.5 rounded-md border bg-muted/40 p-1">
        {!textOnly && (
          <>
            <ToolButton label="Bold (Ctrl+B)" onClick={() => wrap("**", "bold words")}>
              <Bold />
            </ToolButton>
            <ToolButton label="Italic (Ctrl+I)" onClick={() => wrap("*", "italic words")}>
              <Italic />
            </ToolButton>
            <ToolButton label="Underline (Ctrl+U)" onClick={() => wrap("__", "underlined words")}>
              <Underline />
            </ToolButton>
            <ToolButton label="Heading" onClick={() => lines("heading")}>
              <Heading />
            </ToolButton>
            <span className="mx-1 h-5 w-px bg-border" aria-hidden />
          </>
        )}
        <ToolButton label="Link (Ctrl+K)" onClick={openLink}>
          <Link />
        </ToolButton>
        <ToolButton label="Bulleted list" onClick={() => lines("bullet")}>
          <List />
        </ToolButton>
        <ToolButton label="Numbered list" onClick={() => lines("numbered")}>
          <ListOrdered />
        </ToolButton>
      </div>
      {link && (
        <div className="flex flex-col gap-2 rounded-md border p-3">
          <div className="grid gap-2 sm:grid-cols-2">
            <Input
              aria-label="Words to show"
              placeholder="Words to show (e.g. the packing list)"
              value={link.words}
              onChange={(e) => setLink({ ...link, words: e.target.value })}
            />
            <Input
              aria-label="Link address"
              placeholder="https://…, an email, or a merge field like {photos_link}"
              autoFocus
              value={link.url}
              onChange={(e) => setLink({ ...link, url: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  addLink();
                } else if (e.key === "Escape") {
                  setLink(null);
                }
              }}
            />
          </div>
          <div className="flex items-center gap-2">
            <Button type="button" size="sm" disabled={!url} onClick={addLink}>
              Add link
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setLink(null)}>
              Cancel
            </Button>
            {link.url.trim() && !url && <span className="text-xs text-muted-foreground">That doesn&apos;t look like a web or email address.</span>}
          </div>
        </div>
      )}
    </div>
  );

  return { toolbar, onKeyDown };
}
