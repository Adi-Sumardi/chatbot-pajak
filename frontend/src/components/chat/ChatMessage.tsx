"use client";

import { useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { AlertCircle, Check, Copy, FileSpreadsheet, FileText, Loader2, Sparkles } from "lucide-react";
import { cn } from "@/lib/utils";
import { downloadFile } from "@/lib/download";
import type { FileAttachment } from "@/lib/hooks/useChat";
import { useToast, errorMessage } from "@/components/common/Toast";
import { modelLabel } from "./ModelSelector";

interface ChatMessageProps {
  role: "user" | "assistant" | "system";
  content: string;
  messageId?: string;
  aiModel?: string;
  files?: FileAttachment[];
  isStreaming?: boolean;
  failed?: string;
  onRetry?: () => void;
}

// Answers with a markdown table can be exported; this keeps the buttons after a reload
const HAS_TABLE = /^\s*\|.*\|\s*$/m;

export function AiAvatar() {
  return (
    <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-navy text-gold">
      <Sparkles className="size-[18px]" />
    </span>
  );
}

export function TypingBubble() {
  return (
    <div className="flex items-center gap-3.5" role="status" aria-label="AI sedang menyiapkan jawaban">
      <AiAvatar />
      <div className="flex items-center gap-2.5 rounded-full border bg-card px-4 py-2.5 text-[13px] font-semibold text-muted-foreground">
        <span className="flex gap-1">
          {[0, 150, 300].map((d) => (
            <span key={d} className="size-[7px] animate-bounce rounded-full bg-primary" style={{ animationDelay: `${d}ms` }} />
          ))}
        </span>
        AI sedang menyiapkan jawaban…
      </div>
    </div>
  );
}

export default function ChatMessage({ role, content, messageId, aiModel, files, isStreaming, failed, onRetry }: ChatMessageProps) {
  const toast = useToast();
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const isUser = role === "user";

  const exportAs = async (format: "excel" | "pdf", msgId?: string) => {
    const id = msgId || messageId;
    if (!id || id.startsWith("temp-")) return;
    setBusy(format);
    try {
      await downloadFile(`/chat/messages/${id}/export?format=${format}`, `jawaban.${format === "excel" ? "xlsx" : "pdf"}`);
    } catch (e) {
      toast(errorMessage(e, "Gagal membuat file. Coba lagi."), "error");
    } finally {
      setBusy(null);
    }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(content);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      toast("Tidak bisa menyalin ke clipboard.", "error");
    }
  };

  if (isUser) {
    return (
      <div className="flex max-w-[88%] flex-col items-end gap-2 self-end sm:max-w-[78%]">
        <div className="whitespace-pre-wrap rounded-[20px_20px_6px_20px] bg-primary px-[18px] py-3.5 text-[15px] leading-relaxed text-white">
          {content}
        </div>
        {failed && (
          <div
            role="alert"
            className="flex items-center gap-2.5 rounded-xl border border-[#F5C2BD] bg-[#FFF4F2] py-2 pr-2 pl-3 text-[13px] font-semibold text-debit dark:border-debit/30 dark:bg-debit-soft"
          >
            <AlertCircle className="size-4 shrink-0" />
            {failed}
            {onRetry && (
              <button
                type="button"
                onClick={onRetry}
                className="h-8 rounded-lg bg-[#A1170E] px-3 text-[13px] font-bold text-white"
              >
                Coba lagi
              </button>
            )}
          </div>
        )}
      </div>
    );
  }

  const exportable = !isStreaming && messageId && !messageId.startsWith("temp-") && (files?.length || HAS_TABLE.test(content));
  const formats: FileAttachment[] =
    files && files.length > 0
      ? files
      : [
          { format: "excel", message_id: messageId || "" },
          { format: "pdf", message_id: messageId || "" },
        ];

  return (
    <div className="flex items-start gap-3.5">
      <AiAvatar />
      <div className="flex min-w-0 flex-1 flex-col gap-3 rounded-[6px_20px_20px_20px] border bg-card px-5 py-[18px]">
        <div
          className={cn(
            "prose prose-sm max-w-none text-[15px] text-foreground dark:prose-invert",
            "prose-p:my-2 prose-p:leading-[1.75]",
            "prose-headings:font-extrabold prose-headings:text-foreground prose-h1:text-lg prose-h2:text-base prose-h3:text-[15px]",
            "prose-ul:my-2.5 prose-ol:my-2.5 prose-li:my-0.5 prose-li:leading-[1.7]",
            "prose-strong:font-bold prose-strong:text-foreground",
            "prose-code:rounded prose-code:bg-secondary prose-code:px-1.5 prose-code:py-0.5 prose-code:text-[13px] prose-code:font-normal prose-code:text-primary prose-code:before:content-none prose-code:after:content-none",
            "prose-pre:my-3 prose-pre:rounded-xl prose-pre:border prose-pre:bg-surface-2 prose-pre:text-foreground",
            "prose-blockquote:rounded-r-lg prose-blockquote:border-l-primary/50 prose-blockquote:bg-secondary/60 prose-blockquote:px-4 prose-blockquote:py-1 prose-blockquote:not-italic",
            "prose-table:my-3 prose-table:overflow-hidden prose-table:rounded-xl prose-table:border prose-th:bg-surface-2 prose-th:px-3.5 prose-th:py-2.5 prose-th:text-muted-foreground prose-td:px-3.5 prose-td:py-2.5 prose-td:tabular-nums",
            "prose-a:font-semibold prose-a:text-primary prose-a:no-underline hover:prose-a:underline"
          )}
        >
          <ReactMarkdown remarkPlugins={[remarkGfm]}>{content}</ReactMarkdown>
          {isStreaming && <span className="ml-1 inline-block h-4 w-1 animate-pulse rounded-full bg-primary/60 align-middle" />}
        </div>

        {!isStreaming && (
          <div className="flex flex-wrap items-center gap-2 pt-1">
            {exportable &&
              formats.map((f) => (
                <button
                  key={f.format}
                  type="button"
                  onClick={() => exportAs(f.format, f.message_id)}
                  disabled={busy !== null}
                  className={cn(
                    "inline-flex h-[38px] items-center gap-2 rounded-[10px] border px-3.5 text-[13px] font-bold disabled:opacity-60",
                    f.format === "excel"
                      ? "border-[#BFE6CF] bg-[#EEFAF3] text-credit dark:border-credit/30 dark:bg-credit-soft"
                      : "border-[#F5C2BD] bg-[#FFF4F2] text-debit dark:border-debit/30 dark:bg-debit-soft"
                  )}
                >
                  {busy === f.format ? (
                    <Loader2 className="size-4 animate-spin" />
                  ) : f.format === "excel" ? (
                    <FileSpreadsheet className="size-4" />
                  ) : (
                    <FileText className="size-4" />
                  )}
                  {f.format === "excel" ? "Excel" : "PDF"}
                </button>
              ))}
            <span className="flex-1" />
            {aiModel && <span className="text-xs font-semibold text-muted-foreground">{modelLabel(aiModel, true)}</span>}
            <button
              type="button"
              aria-label="Salin jawaban"
              onClick={copy}
              className="flex size-[38px] items-center justify-center rounded-[10px] text-muted-foreground hover:bg-muted"
            >
              {copied ? <Check className="size-4 text-credit" /> : <Copy className="size-4" />}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
