"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Download, FileText, Loader2, MoreVertical, Search, Sparkles, Trash2, Upload, X } from "lucide-react";
import api from "@/lib/api";
import { downloadFile } from "@/lib/download";
import { formatBytes, shortWhen } from "@/lib/format";
import { cn } from "@/lib/utils";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { errorMessage, useToast } from "@/components/common/Toast";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

interface Doc {
  id: string;
  file_name: string;
  file_size: number | null;
  mime_type: string | null;
  doc_type: string | null;
  extracted_text: string | null;
  created_at: string;
}

const TYPES: Record<string, { label: string; chip: string; filterLabel: string }> = {
  faktur_pajak: {
    label: "Faktur Pajak",
    filterLabel: "Faktur",
    chip: "bg-[#E8EEFF] text-[#2440A8] border-[#D5DEFA] dark:bg-[#2440A8]/25 dark:text-[#C5D3FF] dark:border-transparent",
  },
  bukti_potong: {
    label: "Bukti Potong",
    filterLabel: "Bukti Potong",
    chip: "bg-[#F1E8FF] text-[#6127B5] border-[#E4D3FB] dark:bg-[#6127B5]/25 dark:text-[#D8C2FF] dark:border-transparent",
  },
  rekening_koran: {
    label: "Rekening Koran",
    filterLabel: "Rek. Koran",
    chip: "bg-[#DCF5E7] text-[#0B6B3A] border-[#BFE6CF] dark:bg-credit-soft dark:text-credit dark:border-transparent",
  },
  spt: {
    label: "SPT",
    filterLabel: "SPT",
    chip: "bg-[#FFEAD5] text-[#9A3412] border-[#F8D3B0] dark:bg-[#9A3412]/25 dark:text-[#FFC9A3] dark:border-transparent",
  },
  other: { label: "Lainnya", filterLabel: "Lainnya", chip: "bg-muted text-muted-foreground border-border" },
};
const typeOf = (t: string | null) => TYPES[t || "other"] ?? TYPES.other;
const extOf = (name: string) => (name.split(".").pop() || "").toUpperCase();

const ACCEPT = [".pdf", ".jpg", ".jpeg", ".png", ".xlsx", ".xls"];
const MAX_MB = 50;

export default function DocumentsPage() {
  const toast = useToast();
  const [docs, setDocs] = useState<Doc[] | null>(null);
  const [filter, setFilter] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [uploading, setUploading] = useState(0);
  const [selected, setSelected] = useState<Doc | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Doc | null>(null);
  const [deleting, setDeleting] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const fetchDocs = useCallback(async () => {
    try {
      const res = await api.get<Doc[]>("/documents/");
      setDocs(res.data);
    } catch (e) {
      setDocs((prev) => prev ?? []);
      toast(errorMessage(e, "Gagal memuat dokumen."), "error");
    }
  }, [toast]);

  useEffect(() => {
    fetchDocs();
  }, [fetchDocs]);

  const counts = useMemo(() => {
    const c: Record<string, number> = {};
    (docs ?? []).forEach((d) => {
      const k = d.doc_type || "other";
      c[k] = (c[k] || 0) + 1;
    });
    return c;
  }, [docs]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (docs ?? []).filter(
      (d) =>
        (!filter || (d.doc_type || "other") === filter) &&
        (!q || d.file_name.toLowerCase().includes(q) || (d.extracted_text || "").toLowerCase().includes(q))
    );
  }, [docs, filter, query]);

  const upload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    e.target.value = "";
    for (const file of files) {
      const ext = "." + (file.name.split(".").pop() || "").toLowerCase();
      if (!ACCEPT.includes(ext)) {
        toast(`"${file.name}" tidak didukung. Gunakan PDF, JPG, PNG, atau Excel.`, "error");
        continue;
      }
      if (file.size > MAX_MB * 1024 * 1024) {
        toast(`"${file.name}" ${formatBytes(file.size)}, maksimal ${MAX_MB} MB.`, "error");
        continue;
      }
      setUploading((n) => n + 1);
      try {
        const form = new FormData();
        form.append("file", file);
        await api.post("/documents/upload", form, { headers: { "Content-Type": "multipart/form-data" } });
        toast(`"${file.name}" berhasil diunggah.`, "success");
      } catch (err) {
        toast(errorMessage(err, `Gagal mengunggah "${file.name}".`), "error");
      } finally {
        setUploading((n) => n - 1);
      }
    }
    fetchDocs();
  };

  const openDoc = async (d: Doc) => {
    setSelected(d);
    setLoadingDetail(true);
    try {
      const res = await api.get<Doc>(`/documents/${d.id}`);
      setSelected((cur) => (cur?.id === d.id ? res.data : cur));
    } catch (e) {
      toast(errorMessage(e, "Gagal memuat detail dokumen."), "error");
    } finally {
      setLoadingDetail(false);
    }
  };

  const download = async (d: Doc) => {
    try {
      await downloadFile(`/documents/${d.id}/file`, d.file_name);
    } catch (e) {
      toast(errorMessage(e, "Gagal mengunduh dokumen."), "error");
    }
  };

  const doDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await api.delete(`/documents/${deleteTarget.id}`);
      setDocs((prev) => (prev ?? []).filter((d) => d.id !== deleteTarget.id));
      if (selected?.id === deleteTarget.id) setSelected(null);
      setDeleteTarget(null);
      toast("Dokumen dihapus.", "success");
    } catch (e) {
      toast(errorMessage(e, "Gagal menghapus dokumen."), "error");
    } finally {
      setDeleting(false);
    }
  };

  const filterKeys = ["faktur_pajak", "bukti_potong", "rekening_koran", "spt", "other"].filter((k) => k !== "other" || counts.other);

  return (
    <div className="flex h-full overflow-hidden">
      <main className="min-w-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-[1180px] flex-col gap-5 px-4 py-6 sm:px-8 sm:py-7">
          <header className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex flex-col gap-1">
              <h1 className="text-[24px] font-extrabold tracking-tight sm:text-[28px]">Dokumen</h1>
              <span className="text-sm text-muted-foreground">Semua file yang Anda unggah, termasuk lampiran chat.</span>
            </div>
            <Button onClick={() => inputRef.current?.click()} disabled={uploading > 0}>
              {uploading > 0 ? <Loader2 className="animate-spin" /> : <Upload />}
              {uploading > 0 ? "Mengunggah..." : "Unggah dokumen"}
            </Button>
            <input ref={inputRef} type="file" multiple className="hidden" accept={ACCEPT.join(",")} onChange={upload} />
          </header>

          <div className="flex flex-wrap items-center gap-2.5">
            <div className="flex h-11 min-w-[240px] flex-[1_1_260px] items-center gap-2 rounded-xl border bg-card px-3.5 text-muted-foreground focus-within:border-primary">
              <Search className="size-[18px] shrink-0" />
              <label htmlFor="doc-search" className="sr-only">
                Cari dokumen
              </label>
              <input
                id="doc-search"
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Cari nama file atau isi teks…"
                className="min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
              />
            </div>
            <button
              type="button"
              aria-pressed={!filter}
              onClick={() => setFilter(null)}
              className={cn(
                "h-10 rounded-full px-3.5 text-[13px] font-bold",
                !filter ? "bg-navy text-white" : "border bg-card text-muted-foreground"
              )}
            >
              Semua · {docs?.length ?? 0}
            </button>
            {filterKeys.map((k) => (
              <button
                key={k}
                type="button"
                aria-pressed={filter === k}
                onClick={() => setFilter(filter === k ? null : k)}
                className={cn(
                  "h-10 rounded-full border px-3.5 text-[13px] font-bold",
                  filter === k ? "bg-navy text-white border-transparent" : TYPES[k].chip
                )}
              >
                {TYPES[k].filterLabel} · {counts[k] || 0}
              </button>
            ))}
          </div>

          {docs === null ? (
            <div className="grid grid-cols-[repeat(auto-fill,minmax(230px,1fr))] gap-3.5">
              {[0, 1, 2, 3, 4, 5].map((i) => (
                <div key={i} className="h-[168px] animate-pulse rounded-[18px] bg-muted" />
              ))}
            </div>
          ) : visible.length === 0 ? (
            <div className="flex flex-col items-center gap-3 rounded-[22px] border border-dashed bg-card p-12 text-center">
              <span className="flex size-14 items-center justify-center rounded-2xl bg-secondary text-primary">
                <FileText className="size-7" />
              </span>
              <h2 className="text-lg font-extrabold">{docs.length === 0 ? "Belum ada dokumen" : "Tidak ada yang cocok"}</h2>
              <p className="max-w-sm text-sm text-muted-foreground">
                {docs.length === 0
                  ? "Unggah faktur, bukti potong, atau SPT. Teksnya bisa langsung ditanyakan ke Chat AI."
                  : "Coba kata kunci lain atau hapus filter."}
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-[repeat(auto-fill,minmax(230px,1fr))] gap-3.5">
              {visible.map((d) => {
                const t = typeOf(d.doc_type);
                const isSel = selected?.id === d.id;
                return (
                  <article
                    key={d.id}
                    className={cn(
                      "flex flex-col gap-2.5 rounded-[18px] bg-card p-4",
                      isSel ? "border-2 border-primary" : "border hover:border-input"
                    )}
                  >
                    <div className="flex items-start justify-between">
                      <span className={cn("flex size-11 items-center justify-center rounded-xl", t.chip)}>
                        <FileText className="size-[22px]" />
                      </span>
                      <DropdownMenu>
                        <DropdownMenuTrigger
                          aria-label={`Opsi dokumen ${d.file_name}`}
                          className="flex size-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted"
                        >
                          <MoreVertical className="size-4" />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="w-48">
                          <DropdownMenuItem onClick={() => download(d)}>
                            <Download />
                            Unduh
                          </DropdownMenuItem>
                          <DropdownMenuItem render={<Link href={`/chat?doc=${d.id}&name=${encodeURIComponent(d.file_name)}`} />}>
                            <Sparkles />
                            Tanya AI
                          </DropdownMenuItem>
                          <DropdownMenuItem variant="destructive" onClick={() => setDeleteTarget(d)}>
                            <Trash2 />
                            Hapus…
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                    <button type="button" onClick={() => openDoc(d)} className="flex flex-col gap-2.5 text-left">
                      <strong className="break-words text-sm leading-snug">{d.file_name}</strong>
                      <span className={cn("self-start rounded-lg px-[9px] py-1 text-xs font-bold", t.chip)}>{t.label}</span>
                      <span className="text-xs text-muted-foreground">
                        {extOf(d.file_name)}
                        {d.file_size ? ` · ${formatBytes(d.file_size)}` : ""} · {shortWhen(d.created_at)}
                      </span>
                    </button>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      </main>

      {selected && (
        <>
          <div className="fixed inset-0 z-40 bg-[#0B2545]/40 xl:hidden" onClick={() => setSelected(null)} aria-hidden="true" />
          <aside
            aria-label="Pratinjau dokumen"
            className="fixed inset-y-0 right-0 z-50 flex w-full max-w-[420px] flex-col gap-4 overflow-y-auto border-l bg-card p-6 shadow-2xl xl:static xl:z-auto xl:w-[400px] xl:shadow-none"
          >
            <div className="flex items-start justify-between gap-2.5">
              <div className="flex min-w-0 flex-col gap-1.5">
                <span className={cn("self-start rounded-lg px-[9px] py-1 text-xs font-bold", typeOf(selected.doc_type).chip)}>
                  {typeOf(selected.doc_type).label}
                </span>
                <h2 className="break-words text-lg font-extrabold">{selected.file_name}</h2>
                <span className="text-[13px] text-muted-foreground">
                  {extOf(selected.file_name)}
                  {selected.file_size ? ` · ${formatBytes(selected.file_size)}` : ""} · diunggah{" "}
                  {new Date(selected.created_at).toLocaleDateString("id-ID", { day: "numeric", month: "short", year: "numeric" })}
                </span>
              </div>
              <button
                type="button"
                aria-label="Tutup pratinjau"
                onClick={() => setSelected(null)}
                className="flex size-9 shrink-0 items-center justify-center rounded-[10px] bg-muted"
              >
                <X className="size-[18px]" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <Link
                href={`/chat?doc=${selected.id}&name=${encodeURIComponent(selected.file_name)}`}
                className="flex h-[42px] items-center justify-center gap-2 rounded-xl bg-primary text-sm font-bold text-white hover:bg-primary/90"
              >
                <Sparkles className="size-[18px]" />
                Tanya AI
              </Link>
              <Button variant="outline" className="h-[42px]" onClick={() => download(selected)}>
                <Download />
                Unduh
              </Button>
            </div>
            <div className="flex flex-col gap-2">
              <span className="text-xs font-bold tracking-[0.08em] text-muted-foreground">TEKS YANG DIEKSTRAK</span>
              {loadingDetail ? (
                <div className="h-40 animate-pulse rounded-[14px] bg-muted" />
              ) : selected.extracted_text ? (
                <div className="max-h-[420px] overflow-y-auto rounded-[14px] border bg-surface-2 p-3.5 font-mono text-xs leading-[1.7] whitespace-pre-line">
                  {selected.extracted_text}
                </div>
              ) : (
                <p className="rounded-[14px] bg-surface-2 p-3.5 text-[13px] text-muted-foreground">
                  Tidak ada teks yang bisa diekstrak (mis. gambar atau PDF hasil scan).
                </p>
              )}
            </div>
            <div className="flex-1" />
            <Button variant="destructive" className="h-[42px]" onClick={() => setDeleteTarget(selected)}>
              <Trash2 />
              Hapus dokumen…
            </Button>
          </aside>
        </>
      )}

      <ConfirmDialog
        open={!!deleteTarget}
        onOpenChange={(o) => !o && setDeleteTarget(null)}
        title="Hapus dokumen?"
        description={
          <>
            <strong className="text-foreground">{deleteTarget?.file_name}</strong> akan dihapus permanen, termasuk dari
            percakapan yang memakainya.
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
