"use client";

import { Fragment, useState } from "react";
import { Archive, ArchiveRestore, MoreVertical, Pencil, Plus, Search, Trash2, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { dayGroup, shortWhen } from "@/lib/format";
import type { Conversation } from "@/lib/hooks/useChat";
import { modelLabel } from "./ModelSelector";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

interface ConversationListProps {
  conversations: Conversation[];
  loading: boolean;
  currentId?: string;
  tab: "active" | "archived";
  onTabChange: (t: "active" | "archived") => void;
  onSelect: (id: string) => void;
  onNew: () => void;
  onRename: (c: Conversation) => void;
  onArchive: (c: Conversation, archived: boolean) => void;
  onDelete: (c: Conversation) => void;
  onSearch: (q: string) => void;
  open: boolean;
  onClose: () => void;
}

export default function ConversationList(props: ConversationListProps) {
  const { conversations, loading, currentId, tab, onTabChange, onSelect, onNew, onRename, onArchive, onDelete, onSearch, open, onClose } =
    props;
  const [query, setQuery] = useState("");

  let lastGroup = "";
  return (
    <>
      {open && <div className="fixed inset-0 z-40 bg-[#0B2545]/40 lg:hidden" onClick={onClose} aria-hidden="true" />}
      <aside
        aria-label="Daftar percakapan"
        className={cn(
          "flex w-[300px] shrink-0 flex-col border-r bg-card",
          "fixed inset-y-0 left-0 z-50 transition-transform duration-200 lg:static lg:z-auto lg:translate-x-0",
          open ? "translate-x-0 shadow-2xl" : "-translate-x-full"
        )}
      >
        <div className="flex flex-col gap-3.5 px-[18px] pt-5 pb-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-xl font-extrabold">Percakapan</h2>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                aria-label="Percakapan baru"
                onClick={onNew}
                className="flex size-10 items-center justify-center rounded-xl bg-primary text-white hover:bg-primary/90"
              >
                <Plus className="size-[18px]" />
              </button>
              <button
                type="button"
                aria-label="Tutup daftar"
                onClick={onClose}
                className="flex size-10 items-center justify-center rounded-xl bg-muted lg:hidden"
              >
                <X className="size-[18px]" />
              </button>
            </div>
          </div>
          <div role="tablist" aria-label="Filter percakapan" className="flex rounded-xl bg-muted p-1">
            {(["active", "archived"] as const).map((t) => (
              <button
                key={t}
                role="tab"
                type="button"
                aria-selected={tab === t}
                onClick={() => onTabChange(t)}
                className={cn(
                  "h-9 flex-1 rounded-[9px] text-sm",
                  tab === t ? "bg-card font-bold text-foreground shadow-sm" : "font-semibold text-muted-foreground"
                )}
              >
                {t === "active" ? "Aktif" : "Arsip"}
              </button>
            ))}
          </div>
          <div className="flex h-[42px] items-center gap-2 rounded-xl border px-3 text-muted-foreground focus-within:border-primary">
            <Search className="size-[18px] shrink-0" />
            <label htmlFor="conv-search" className="sr-only">
              Cari percakapan
            </label>
            <input
              id="conv-search"
              type="search"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                onSearch(e.target.value);
              }}
              placeholder="Cari percakapan…"
              className="min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
            />
          </div>
        </div>

        <div className="flex flex-1 flex-col gap-0.5 overflow-y-auto px-2.5 pb-4">
          {loading && conversations.length === 0 ? (
            [0, 1, 2, 3].map((i) => <div key={i} className="mx-2.5 my-1.5 h-12 animate-pulse rounded-xl bg-muted" />)
          ) : conversations.length === 0 ? (
            <p className="px-3 py-8 text-center text-sm text-muted-foreground">
              {query ? "Tidak ada yang cocok." : tab === "archived" ? "Belum ada percakapan yang diarsipkan." : "Belum ada percakapan."}
            </p>
          ) : (
            conversations.map((c) => {
              const group = dayGroup(c.updated_at);
              const showGroup = group !== lastGroup;
              lastGroup = group;
              const active = c.id === currentId;
              return (
                <Fragment key={c.id}>
                  {showGroup && (
                    <span className="px-2.5 pt-3.5 pb-1.5 text-xs font-bold tracking-[0.08em] text-muted-foreground">{group}</span>
                  )}
                  <div
                    className={cn(
                      "group flex items-center gap-1 rounded-xl pr-1",
                      active ? "bg-secondary" : "hover:bg-surface-2"
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => onSelect(c.id)}
                      aria-current={active ? "true" : undefined}
                      className="flex min-w-0 flex-1 items-center gap-2.5 p-2.5 text-left"
                    >
                      <span className={cn("size-2 shrink-0 rounded-full", active ? "bg-primary" : "bg-transparent")} />
                      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                        <strong
                          className={cn(
                            "truncate text-sm",
                            active ? "font-bold text-[#13315C] dark:text-secondary-foreground" : "font-semibold"
                          )}
                        >
                          {c.title || "Percakapan baru"}
                        </strong>
                        <span className="text-xs text-muted-foreground">
                          {modelLabel(c.ai_model, true)} · {shortWhen(c.updated_at)}
                        </span>
                      </span>
                    </button>
                    <DropdownMenu>
                      <DropdownMenuTrigger
                        aria-label={`Opsi percakapan ${c.title || ""}`}
                        className="flex size-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground"
                      >
                        <MoreVertical className="size-4" />
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="w-48">
                        <DropdownMenuItem onClick={() => onRename(c)}>
                          <Pencil />
                          Ganti nama
                        </DropdownMenuItem>
                        {tab === "active" ? (
                          <DropdownMenuItem onClick={() => onArchive(c, true)}>
                            <Archive />
                            Arsipkan
                          </DropdownMenuItem>
                        ) : (
                          <DropdownMenuItem onClick={() => onArchive(c, false)}>
                            <ArchiveRestore />
                            Pulihkan
                          </DropdownMenuItem>
                        )}
                        <DropdownMenuItem variant="destructive" onClick={() => onDelete(c)}>
                          <Trash2 />
                          Hapus…
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                </Fragment>
              );
            })
          )}
        </div>
      </aside>
    </>
  );
}
