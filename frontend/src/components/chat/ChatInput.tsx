"use client";

import { useEffect, useRef } from "react";
import { FileText, Loader2, Paperclip, Send, Square, X } from "lucide-react";
import { cn } from "@/lib/utils";

export interface AttachedFile {
  tempId: string;
  name: string;
  docId?: string;
  uploading?: boolean;
  error?: string;
  /** Picked from Dokumen: removing the chip must not delete the document. */
  existing?: boolean;
}

interface ChatInputProps {
  value: string;
  onChange: (v: string) => void;
  onSend: () => void;
  onAttach: () => void;
  onRemoveAttachment: (tempId: string) => void;
  onStop: () => void;
  attachments: AttachedFile[];
  streaming: boolean;
  disabled?: boolean;
}

export default function ChatInput({
  value,
  onChange,
  onSend,
  onAttach,
  onRemoveAttachment,
  onStop,
  attachments,
  streaming,
  disabled,
}: ChatInputProps) {
  const ref = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = Math.min(el.scrollHeight, 200) + "px";
  }, [value]);

  const uploading = attachments.some((a) => a.uploading);
  const canSend = !!value.trim() && !disabled && !uploading && !streaming;

  return (
    <div className="mx-auto flex w-full max-w-[860px] flex-col gap-2.5 px-3 pb-3 sm:px-7 sm:pb-[22px]">
      <div className="flex flex-col gap-2 rounded-[20px] border-[1.5px] border-input bg-card p-2.5 shadow-[0_8px_24px_rgba(15,27,45,.06)] focus-within:border-primary">
        {attachments.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {attachments.map((a) => (
              <span
                key={a.tempId}
                className={cn(
                  "inline-flex max-w-full items-center gap-2 rounded-[10px] py-1.5 pr-1.5 pl-2.5 text-[13px] font-semibold",
                  a.error ? "border border-[#F5C2BD] bg-[#FFF4F2] text-debit dark:bg-debit-soft" : "bg-muted"
                )}
              >
                {a.uploading ? (
                  <Loader2 className="size-4 shrink-0 animate-spin text-primary" />
                ) : (
                  <FileText className={cn("size-4 shrink-0", a.error ? "text-debit" : "text-primary")} />
                )}
                <span className="truncate">
                  {a.name}
                  {a.error ? ` · ${a.error}` : ""}
                </span>
                <button
                  type="button"
                  aria-label={`Hapus lampiran ${a.name}`}
                  onClick={() => onRemoveAttachment(a.tempId)}
                  className="flex size-6 shrink-0 items-center justify-center rounded-md hover:bg-black/5"
                >
                  <X className="size-3.5" />
                </button>
              </span>
            ))}
          </div>
        )}
        <div className="flex items-end gap-2">
          <button
            type="button"
            aria-label="Lampirkan file"
            onClick={onAttach}
            disabled={disabled || streaming}
            className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-muted text-[#13315C] disabled:opacity-50 dark:text-secondary-foreground"
          >
            <Paperclip className="size-[18px]" />
          </button>
          <label htmlFor="chat-input" className="sr-only">
            Pesan
          </label>
          <textarea
            id="chat-input"
            ref={ref}
            rows={1}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                if (canSend) onSend();
              }
            }}
            placeholder="Tanyakan soal PPh, PPN, faktur, atau dokumen terlampir…"
            className="max-h-[200px] min-w-0 flex-1 resize-none bg-transparent px-1 py-[11px] text-[15px] leading-normal outline-none placeholder:text-muted-foreground"
          />
          {streaming ? (
            <button
              type="button"
              aria-label="Hentikan jawaban"
              onClick={onStop}
              className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-navy text-white"
            >
              <Square className="size-4 fill-current" />
            </button>
          ) : (
            <button
              type="button"
              aria-label="Kirim pesan"
              onClick={onSend}
              disabled={!canSend}
              className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-primary text-white disabled:opacity-40"
            >
              <Send className="size-[18px]" />
            </button>
          )}
        </div>
      </div>
      <span className="text-center text-xs text-muted-foreground">
        <span className="hidden sm:inline">Enter kirim · Shift+Enter baris baru · </span>Jawaban AI bukan nasihat hukum resmi, cek
        kembali ke regulasi.
      </span>
    </div>
  );
}
