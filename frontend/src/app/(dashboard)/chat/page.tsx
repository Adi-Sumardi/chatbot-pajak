"use client";

import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { ArrowDown, Menu, MessageSquare, Sparkles } from "lucide-react";
import api from "@/lib/api";
import { useChat, type Conversation } from "@/lib/hooks/useChat";
import ConversationList from "@/components/chat/ConversationList";
import ChatMessage, { TypingBubble } from "@/components/chat/ChatMessage";
import ChatInput, { type AttachedFile } from "@/components/chat/ChatInput";
import ModelSelector from "@/components/chat/ModelSelector";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { errorMessage, useToast } from "@/components/common/Toast";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";

const MAX_UPLOAD_MB = 50;
const ACCEPT = [".pdf", ".jpg", ".jpeg", ".png", ".xlsx", ".xls"];
const SUGGESTIONS = ["Tarif PPN 2026", "Hitung PPh 21 metode TER untuk gaji Rp 12 juta", "Kapan batas lapor SPT Masa?", "Objek PPh 23 atas jasa"];

function ChatPageInner() {
  const chat = useChat();
  const {
    conversations,
    currentConversation,
    messages,
    isStreaming,
    streamingContent,
    fetchConversations,
    startNewChat,
    selectConversation,
    deleteConversation,
    setArchived,
    renameConversation,
    sendMessage,
    stop,
  } = chat;
  const toast = useToast();
  const router = useRouter();
  const params = useSearchParams();

  const [tab, setTab] = useState<"active" | "archived">("active");
  const [listLoading, setListLoading] = useState(true);
  const [aiModel, setAiModel] = useState("claude");
  const [input, setInput] = useState("");
  const [attachments, setAttachments] = useState<AttachedFile[]>([]);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [renameTarget, setRenameTarget] = useState<Conversation | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<Conversation | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [atBottom, setAtBottom] = useState(true);

  const scrollRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const searchRef = useRef("");
  const handledParams = useRef(false);

  const loadList = useCallback(
    async (search = searchRef.current, which = tab) => {
      setListLoading(true);
      try {
        await fetchConversations(search || undefined, which === "archived");
      } catch (e) {
        toast(errorMessage(e, "Gagal memuat daftar percakapan."), "error");
      } finally {
        setListLoading(false);
      }
    },
    [fetchConversations, tab, toast]
  );

  useEffect(() => {
    loadList();
  }, [loadList]);

  const open = useCallback(
    async (id: string) => {
      try {
        const conv = await selectConversation(id);
        // Replies continue with the model this conversation uses
        setAiModel(conv.ai_model === "openai" ? "openai" : "claude");
        setAttachments([]);
        setSidebarOpen(false);
        setAtBottom(true);
      } catch (e) {
        toast(errorMessage(e, "Percakapan tidak bisa dibuka."), "error");
      }
    },
    [selectConversation, toast]
  );

  // Deep links from Beranda: ?c=<id> opens, ?q=<text> asks, ?new=1 starts fresh
  useEffect(() => {
    if (handledParams.current) return;
    handledParams.current = true;
    const c = params.get("c");
    const q = params.get("q");
    const doc = params.get("doc");
    if (doc) {
      // "Tanya AI" from Dokumen: new chat with that document attached
      startNewChat();
      setAttachments([{ tempId: `doc-${doc}`, docId: doc, name: params.get("name") || "Dokumen", existing: true }]);
    }
    if (c) open(c);
    else if (q) {
      startNewChat();
      sendMessage(q, aiModel).then(() => loadList());
    } else if (params.get("new")) startNewChat();
    if (c || q || doc || params.get("new")) router.replace("/chat");
  }, [params, open, startNewChat, sendMessage, aiModel, router, loadList]);

  // Follow new tokens only if the reader is already at the bottom
  useEffect(() => {
    const el = scrollRef.current;
    if (el && atBottom) el.scrollTop = el.scrollHeight;
  }, [messages, streamingContent, isStreaming, atBottom]);

  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    setAtBottom(el.scrollHeight - el.scrollTop - el.clientHeight < 80);
  };

  const scrollToBottom = () => {
    const el = scrollRef.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    setAtBottom(true);
  };

  const handleNew = () => {
    startNewChat();
    setAttachments([]);
    setInput("");
    setSidebarOpen(false);
  };

  const handleSend = async () => {
    const text = input.trim();
    if (!text) return;
    const docIds = attachments.filter((a) => a.docId && !a.error).map((a) => a.docId!);
    setInput("");
    setAttachments([]);
    setAtBottom(true);
    await sendMessage(text, aiModel, docIds);
    loadList(); // new conversation / updated title and order
  };

  const handleRetry = (id: string, content: string) => {
    setAtBottom(true);
    sendMessage(content, aiModel, [], id);
  };

  const handleSearch = (q: string) => {
    searchRef.current = q;
    if (searchTimer.current) clearTimeout(searchTimer.current);
    searchTimer.current = setTimeout(() => loadList(q), 300);
  };

  const handleFiles = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    e.target.value = "";
    for (const file of files) {
      const tempId = `att-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const ext = "." + (file.name.split(".").pop() || "").toLowerCase();
      if (!ACCEPT.includes(ext)) {
        setAttachments((p) => [...p, { tempId, name: file.name, error: "format tidak didukung" }]);
        continue;
      }
      if (file.size > MAX_UPLOAD_MB * 1024 * 1024) {
        const mb = Math.round(file.size / 1024 / 1024);
        setAttachments((p) => [...p, { tempId, name: file.name, error: `terlalu besar (${mb} MB, maks ${MAX_UPLOAD_MB})` }]);
        continue;
      }
      setAttachments((p) => [...p, { tempId, name: file.name, uploading: true }]);
      try {
        const form = new FormData();
        form.append("file", file);
        const res = await api.post("/documents/upload", form, { headers: { "Content-Type": "multipart/form-data" } });
        setAttachments((p) => p.map((a) => (a.tempId === tempId ? { ...a, uploading: false, docId: res.data.id } : a)));
      } catch (err) {
        setAttachments((p) =>
          p.map((a) => (a.tempId === tempId ? { ...a, uploading: false, error: errorMessage(err, "gagal diunggah") } : a))
        );
      }
    }
  };

  const removeAttachment = (tempId: string) => {
    const att = attachments.find((a) => a.tempId === tempId);
    setAttachments((p) => p.filter((a) => a.tempId !== tempId));
    // Don't leave an orphan upload on the server
    if (att?.docId && !att.existing) api.delete(`/documents/${att.docId}`).catch(() => {});
  };

  const doRename = async () => {
    if (!renameTarget || !renameValue.trim()) return;
    try {
      await renameConversation(renameTarget.id, renameValue.trim());
      setRenameTarget(null);
    } catch (e) {
      toast(errorMessage(e, "Gagal mengganti nama."), "error");
    }
  };

  const doArchive = async (c: Conversation, archived: boolean) => {
    try {
      await setArchived(c.id, archived);
      toast(archived ? "Percakapan diarsipkan." : "Percakapan dipulihkan.", "success");
    } catch (e) {
      toast(errorMessage(e, "Gagal memperbarui percakapan."), "error");
    }
  };

  const doDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await deleteConversation(deleteTarget.id);
      setDeleteTarget(null);
      toast("Percakapan dihapus.", "success");
    } catch (e) {
      toast(errorMessage(e, "Gagal menghapus percakapan."), "error");
    } finally {
      setDeleting(false);
    }
  };

  const msgCount = messages.filter((m) => m.role !== "system").length;
  const showWelcome = messages.length === 0 && !isStreaming;

  return (
    <div className="flex h-full overflow-hidden">
      <input ref={fileInputRef} type="file" className="hidden" accept={ACCEPT.join(",")} multiple onChange={handleFiles} />

      <ConversationList
        conversations={conversations}
        loading={listLoading}
        currentId={currentConversation?.id}
        tab={tab}
        onTabChange={(t) => setTab(t)}
        onSelect={open}
        onNew={handleNew}
        onRename={(c) => {
          setRenameTarget(c);
          setRenameValue(c.title || "");
        }}
        onArchive={doArchive}
        onDelete={setDeleteTarget}
        onSearch={handleSearch}
        open={sidebarOpen}
        onClose={() => setSidebarOpen(false)}
      />

      <section className="flex min-w-0 flex-1 flex-col bg-background">
        <header className="flex shrink-0 flex-wrap items-center gap-3 border-b bg-card px-4 py-3 sm:px-7 sm:py-3.5">
          <button
            type="button"
            aria-label="Daftar percakapan"
            onClick={() => setSidebarOpen(true)}
            className="flex size-10 items-center justify-center rounded-xl border lg:hidden"
          >
            <Menu className="size-[18px]" />
          </button>
          <div className="flex min-w-0 flex-[1_1_200px] flex-col gap-0.5">
            <h1 className="truncate text-lg font-extrabold">{currentConversation?.title || "Percakapan baru"}</h1>
            <span className="text-[13px] text-muted-foreground">
              {currentConversation ? `${msgCount} pesan` : "Belum disimpan sampai Anda mengirim pesan"}
            </span>
          </div>
          <ModelSelector value={aiModel} onChange={setAiModel} disabled={isStreaming} />
        </header>

        <div ref={scrollRef} onScroll={onScroll} className="relative flex-1 overflow-y-auto">
          <div className="mx-auto flex w-full max-w-[860px] flex-col gap-[22px] px-4 py-6 sm:px-7 sm:py-7">
            {showWelcome && (
              <div className="flex flex-col items-center gap-4 py-10 text-center sm:py-16">
                <span className="flex size-16 items-center justify-center rounded-2xl bg-navy text-gold">
                  <Sparkles className="size-8" />
                </span>
                <h2 className="text-2xl font-extrabold tracking-tight">Tanya apa saja soal pajak</h2>
                <p className="max-w-md text-[15px] leading-relaxed text-muted-foreground">
                  PPh, PPN, faktur, bukti potong, atau lampirkan dokumen untuk dianalisis.
                </p>
                <div className="flex flex-wrap justify-center gap-2 pt-2">
                  {SUGGESTIONS.map((s) => (
                    <button
                      key={s}
                      type="button"
                      onClick={() => setInput(s)}
                      className="h-10 rounded-full border border-[#D6E2FB] bg-card px-4 text-sm font-semibold text-[#13315C] hover:bg-secondary dark:border-border dark:text-secondary-foreground"
                    >
                      {s}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {messages.map((m) => (
              <ChatMessage
                key={m.id}
                role={m.role}
                content={m.content}
                messageId={m.id}
                aiModel={m.ai_model}
                files={m.files}
                failed={m.failed}
                onRetry={m.failed ? () => handleRetry(m.id, m.content) : undefined}
              />
            ))}

            {isStreaming &&
              (streamingContent ? (
                <ChatMessage role="assistant" content={streamingContent} aiModel={aiModel} isStreaming />
              ) : (
                <TypingBubble />
              ))}
          </div>
        </div>

        {!atBottom && (
          <div className="relative">
            <button
              type="button"
              onClick={scrollToBottom}
              className="absolute -top-12 left-1/2 inline-flex h-[34px] -translate-x-1/2 items-center gap-1.5 rounded-full border bg-card px-3.5 text-[13px] font-bold text-[#13315C] shadow-[0_4px_12px_rgba(15,27,45,.08)] dark:text-secondary-foreground"
            >
              <ArrowDown className="size-4" />
              Ke pesan terbaru
            </button>
          </div>
        )}

        <ChatInput
          value={input}
          onChange={setInput}
          onSend={handleSend}
          onAttach={() => fileInputRef.current?.click()}
          onRemoveAttachment={removeAttachment}
          onStop={stop}
          attachments={attachments}
          streaming={isStreaming}
        />
      </section>

      <Dialog open={!!renameTarget} onOpenChange={(o) => !o && setRenameTarget(null)}>
        <DialogContent className="sm:max-w-md">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              doRename();
            }}
            className="flex flex-col gap-4"
          >
            <DialogTitle className="flex items-center gap-2 text-xl font-extrabold">
              <MessageSquare className="size-5 text-primary" />
              Ganti nama percakapan
            </DialogTitle>
            <div className="flex flex-col gap-1.5">
              <label htmlFor="rename-input" className="text-sm font-semibold">
                Nama
              </label>
              <Input id="rename-input" autoFocus maxLength={255} value={renameValue} onChange={(e) => setRenameValue(e.target.value)} />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <Button type="button" variant="outline" onClick={() => setRenameTarget(null)}>
                Batal
              </Button>
              <Button type="submit" disabled={!renameValue.trim()}>
                Simpan
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={!!deleteTarget}
        onOpenChange={(o) => !o && setDeleteTarget(null)}
        title="Hapus percakapan?"
        description={
          <>
            <strong className="text-foreground">{deleteTarget?.title || "Percakapan ini"}</strong> dan semua pesannya akan
            dihapus permanen. Pilih Arsipkan jika hanya ingin menyembunyikannya.
          </>
        }
        confirmLabel="Hapus"
        destructive
        busy={deleting}
        onConfirm={doDelete}
      />
    </div>
  );
}

export default function ChatPage() {
  return (
    <Suspense>
      <ChatPageInner />
    </Suspense>
  );
}
