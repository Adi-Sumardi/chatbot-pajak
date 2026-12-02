"use client";

import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import {
  AlertCircle,
  Check,
  Download,
  FileText,
  Loader2,
  MoreVertical,
  Pencil,
  ScanLine,
  ScanText,
  Sparkles,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import api from "@/lib/api";
import { BANK_LABELS, bankBadge, bankLabel } from "@/lib/banks";
import { downloadFile } from "@/lib/download";
import { formatBytes, shortWhen } from "@/lib/format";
import { isActiveJob, progressPct, type OCRJob, type OCRResult } from "@/lib/ocr-types";
import { cn } from "@/lib/utils";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { errorMessage, useToast } from "@/components/common/Toast";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

const POLL_INTERVAL_MS = 2000;
const MAX_MB = 50;
const FEATURED_BANKS = ["bca", "mandiri", "bri", "bni", "bsi", "cimb"];

type Filter = "all" | "check" | "corrected";

const toNum = (v: string | number | null | undefined) => {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "string" ? parseFloat(v) : v;
  return Number.isNaN(n) ? null : n;
};
const money = (v: string | number | null | undefined, decimals = 2) => {
  const n = toNum(v);
  return n === null ? "–" : n.toLocaleString("id-ID", { minimumFractionDigits: decimals, maximumFractionDigits: 2 });
};
const ddmmyyyy = (iso: string | null) => {
  if (!iso) return "–";
  const [y, m, d] = iso.slice(0, 10).split("-");
  return d && m && y ? `${d}/${m}/${y}` : iso;
};

function StatusChip({ job }: { job: OCRJob }) {
  if (job.status === "completed")
    return <span className="shrink-0 rounded-full bg-credit-soft px-[9px] py-1 text-xs font-bold text-credit">Selesai</span>;
  if (job.status === "failed")
    return <span className="shrink-0 rounded-full bg-debit-soft px-[9px] py-1 text-xs font-bold text-debit">Gagal</span>;
  if (job.status === "queued")
    return <span className="shrink-0 rounded-full bg-muted px-[9px] py-1 text-xs font-bold text-muted-foreground">Antrean</span>;
  return null;
}

function Stepper({ step }: { step: number }) {
  const steps = ["Unggah", "Proses", "Tinjau", "Ekspor"];
  return (
    <ol className="hidden items-center gap-2 text-[13px] font-bold md:flex" aria-label="Langkah scan">
      {steps.map((label, i) => {
        const n = i + 1;
        const done = n < step;
        const current = n === step;
        return (
          <li key={label} className="flex items-center gap-2">
            {i > 0 && (
              <span aria-hidden="true" className={cn("h-0.5 w-6", done || current ? (done ? "bg-[#BFE6CF]" : "bg-primary") : "bg-input")} />
            )}
            <span className={cn("flex items-center gap-2", done ? "text-credit" : current ? "text-primary" : "text-muted-foreground")}>
              <span
                className={cn(
                  "flex size-[26px] items-center justify-center rounded-full text-[13px]",
                  done ? "bg-credit-soft" : current ? "bg-primary text-white" : "bg-border"
                )}
              >
                {done ? <Check className="size-3.5" /> : n}
              </span>
              {label}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

function ScannerPageInner() {
  const toast = useToast();
  const params = useSearchParams();
  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [bank, setBank] = useState("");
  const [periodYear, setPeriodYear] = useState("");
  const [dragActive, setDragActive] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [jobs, setJobs] = useState<OCRJob[] | null>(null);
  const [selectedJob, setSelectedJob] = useState<OCRJob | null>(null);
  const [results, setResults] = useState<OCRResult[]>([]);
  const [loadingResults, setLoadingResults] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<OCRJob | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [filter, setFilter] = useState<Filter>("all");
  const [exporting, setExporting] = useState(false);
  const [exported, setExported] = useState(false);
  const [editRow, setEditRow] = useState<OCRResult | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Responses for a job the user already clicked away from are ignored
  const selectedIdRef = useRef<string | null>(null);
  const selectedStatusRef = useRef<string | null>(null);

  const yearInvalid = periodYear.trim() !== "" && !/^(20\d\d|2100)$/.test(periodYear.trim());

  const loadResults = useCallback(async (jobId: string, quiet = false) => {
    if (!quiet) setLoadingResults(true);
    try {
      const res = await api.get(`/ocr/jobs/${jobId}/results`);
      if (selectedIdRef.current === jobId) setResults(res.data);
    } catch (err) {
      if (selectedIdRef.current === jobId) {
        setResults([]);
        toast(errorMessage(err, "Gagal memuat hasil scan."), "error");
      }
    } finally {
      if (selectedIdRef.current === jobId) setLoadingResults(false);
    }
  }, [toast]);

  const selectJob = useCallback(
    (job: OCRJob) => {
      selectedIdRef.current = job.id;
      selectedStatusRef.current = job.status;
      setSelectedJob(job);
      setResults([]);
      setFilter("all");
      setExported(false);
      if (job.status === "completed") loadResults(job.id);
      else setLoadingResults(false);
    },
    [loadResults]
  );

  const fetchJobs = useCallback(async () => {
    try {
      const res = await api.get<OCRJob[]>("/ocr/jobs");
      setJobs(res.data);
      const selId = selectedIdRef.current;
      if (selId) {
        const fresh = res.data.find((j) => j.id === selId) ?? null;
        const wasActive = selectedStatusRef.current !== null && isActiveJob(selectedStatusRef.current);
        selectedStatusRef.current = fresh?.status ?? null;
        if (!fresh) selectedIdRef.current = null;
        setSelectedJob(fresh);
        if (fresh && wasActive && fresh.status === "completed") loadResults(fresh.id);
      }
      return res.data;
    } catch (err) {
      setJobs((prev) => prev ?? []);
      toast(errorMessage(err, "Gagal memuat riwayat scan."), "error");
      return null;
    }
  }, [loadResults, toast]);

  useEffect(() => {
    fetchJobs().then((list) => {
      const wanted = params.get("job");
      const job = wanted ? list?.find((j) => j.id === wanted) : list?.[0];
      if (job) selectJob(job);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const hasActiveJobs = !!jobs?.some((j) => isActiveJob(j.status));
  useEffect(() => {
    if (!hasActiveJobs) return;
    const id = setInterval(fetchJobs, POLL_INTERVAL_MS);
    return () => clearInterval(id);
  }, [hasActiveJobs, fetchJobs]);

  const pickFile = (f: File | undefined | null) => {
    if (!f) return;
    if (f.type !== "application/pdf" && !f.name.toLowerCase().endsWith(".pdf")) {
      setFile(null);
      setFileError(`"${f.name}" bukan PDF. Scanner hanya menerima rekening koran PDF.`);
      return;
    }
    if (f.size > MAX_MB * 1024 * 1024) {
      setFile(null);
      setFileError(`File ${formatBytes(f.size)} terlalu besar. Maksimal ${MAX_MB} MB.`);
      return;
    }
    setFileError(null);
    setFile(f);
  };

  const handleDrag = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(e.type === "dragenter" || e.type === "dragover");
  };

  const handleScan = async () => {
    if (!file || yearInvalid) return;
    setScanning(true);
    try {
      const form = new FormData();
      form.append("file", file);
      if (bank) form.append("bank_name", bank);
      if (periodYear.trim()) form.append("period_year", periodYear.trim());
      const res = await api.post<OCRJob>("/ocr/scan", form, {
        headers: { "Content-Type": "multipart/form-data" },
        timeout: 120000, // upload only; extraction runs in the background
      });
      setFile(null);
      setPeriodYear("");
      setBank("");
      setJobs((prev) => [res.data, ...(prev ?? []).filter((j) => j.id !== res.data.id)]);
      selectJob(res.data);
    } catch (err) {
      setFileError(errorMessage(err, "Gagal mengunggah file. Silakan coba lagi."));
    } finally {
      setScanning(false);
    }
  };

  const handleExport = async (job: OCRJob) => {
    setExporting(true);
    try {
      await downloadFile(`/ocr/jobs/${job.id}/export`, `rekening_${job.bank_name || "bank"}.xlsx`);
      if (job.id === selectedJob?.id) setExported(true);
    } catch (err) {
      toast(errorMessage(err, "Gagal membuat file Excel."), "error");
    } finally {
      setExporting(false);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await api.delete(`/ocr/jobs/${deleteTarget.id}`);
      if (selectedJob?.id === deleteTarget.id) {
        selectedIdRef.current = null;
        selectedStatusRef.current = null;
        setSelectedJob(null);
        setResults([]);
      }
      setJobs((prev) => (prev ?? []).filter((j) => j.id !== deleteTarget.id));
      setDeleteTarget(null);
      toast("Hasil scan dihapus.", "success");
    } catch (err) {
      toast(errorMessage(err, "Gagal menghapus scan."), "error");
    } finally {
      setDeleting(false);
    }
  };

  const totalDebit = results.reduce((s, r) => s + (toNum(r.debit) || 0), 0);
  const totalKredit = results.reduce((s, r) => s + (toNum(r.kredit) || 0), 0);
  const mismatchCount = results.filter((r) => r.balance_ok === false).length;
  const correctedCount = results.filter((r) => r.is_corrected).length;
  const aiCount = results.filter((r) => r.source === "cloud_llm" || r.source === "local_llm").length;
  const ocrCount = results.filter((r) => r.source === "ocr").length;
  const visible = results
    .map((row, index) => ({ row, index }))
    .filter(({ row }) => (filter === "check" ? row.balance_ok === false : filter === "corrected" ? row.is_corrected : true));

  const step = !selectedJob ? 1 : isActiveJob(selectedJob.status) ? 2 : selectedJob.status === "completed" ? (exported ? 5 : 3) : 1;

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex max-w-[1400px] flex-col gap-[22px] px-4 py-6 sm:px-8 sm:py-7">
        <header className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-col gap-1">
            <h1 className="text-[24px] font-extrabold tracking-tight sm:text-[28px]">Scanner Rekening Koran</h1>
            <span className="text-sm text-muted-foreground">
              PDF → tabel transaksi → Excel. Proses berjalan di latar, Anda bisa pindah halaman.
            </span>
          </div>
          <Stepper step={step} />
        </header>

        <div className="flex flex-wrap items-start gap-5">
          {/* Left column: upload + history */}
          <div className="flex w-full min-w-0 flex-col gap-4 lg:w-[360px] lg:shrink-0">
            <div className="flex flex-col gap-3.5 rounded-[22px] border bg-card p-[18px]">
              <div
                role="button"
                tabIndex={0}
                aria-label="Pilih atau tarik file PDF"
                onClick={() => fileInputRef.current?.click()}
                onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && fileInputRef.current?.click()}
                onDragEnter={handleDrag}
                onDragLeave={handleDrag}
                onDragOver={handleDrag}
                onDrop={(e) => {
                  handleDrag(e);
                  setDragActive(false);
                  pickFile(e.dataTransfer.files?.[0]);
                }}
                className={cn(
                  "flex cursor-pointer flex-col items-center gap-2.5 rounded-[18px] border-2 border-dashed px-[18px] py-[26px] text-center transition-colors",
                  fileError
                    ? "border-debit/50 bg-debit-soft/40"
                    : dragActive
                      ? "border-primary bg-secondary"
                      : "border-[#9DB8EE] bg-[#F5F8FF] dark:border-primary/40 dark:bg-secondary/40"
                )}
              >
                {file ? (
                  <div className="flex w-full items-center gap-3 text-left">
                    <span className="flex size-[52px] shrink-0 items-center justify-center rounded-2xl bg-primary text-white">
                      <FileText className="size-[26px]" />
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col">
                      <strong className="truncate text-[15px]">{file.name}</strong>
                      <span className="text-[13px] text-muted-foreground">{formatBytes(file.size)} · siap discan</span>
                    </span>
                    <button
                      type="button"
                      aria-label="Batalkan file"
                      onClick={(e) => {
                        e.stopPropagation();
                        setFile(null);
                      }}
                      className="flex size-9 shrink-0 items-center justify-center rounded-[10px] hover:bg-muted"
                    >
                      <X className="size-4" />
                    </button>
                  </div>
                ) : (
                  <>
                    <span className="flex size-[52px] items-center justify-center rounded-2xl bg-primary text-white">
                      <Upload className="size-[26px]" />
                    </span>
                    <strong className="text-base">Tarik PDF ke sini</strong>
                    <span className="text-[13px] text-muted-foreground">
                      atau <span className="font-bold text-primary">pilih file</span> · PDF, maks {MAX_MB} MB
                    </span>
                  </>
                )}
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".pdf,application/pdf"
                  className="hidden"
                  onChange={(e) => {
                    pickFile(e.target.files?.[0]);
                    e.target.value = "";
                  }}
                />
              </div>
              {fileError && (
                <p role="alert" className="flex items-start gap-2 text-[13px] font-semibold text-debit">
                  <AlertCircle className="mt-0.5 size-4 shrink-0" />
                  {fileError}
                </p>
              )}
              <div className="flex flex-wrap justify-center gap-1.5">
                {FEATURED_BANKS.map((b) => (
                  <span key={b} className="rounded-lg bg-muted px-[9px] py-1 text-xs font-bold text-[#13315C] dark:text-secondary-foreground">
                    {BANK_LABELS[b]}
                  </span>
                ))}
                <span className="px-1.5 py-1 text-xs font-bold text-muted-foreground">+4 lainnya</span>
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <div className="flex flex-col gap-1.5">
                  <label htmlFor="sc-bank" className="text-[13px] font-semibold">
                    Bank
                  </label>
                  <select
                    id="sc-bank"
                    value={bank}
                    onChange={(e) => setBank(e.target.value)}
                    className="h-11 rounded-xl border-[1.5px] border-input bg-card px-2.5 text-sm outline-none focus:border-primary"
                  >
                    <option value="">Deteksi otomatis</option>
                    {Object.entries(BANK_LABELS)
                      .filter(([k]) => k !== "other")
                      .map(([k, label]) => (
                        <option key={k} value={k}>
                          {label}
                        </option>
                      ))}
                  </select>
                </div>
                <div className="flex flex-col gap-1.5">
                  <label htmlFor="sc-year" className="text-[13px] font-semibold">
                    Tahun periode
                  </label>
                  <input
                    id="sc-year"
                    inputMode="numeric"
                    maxLength={4}
                    placeholder={String(new Date().getFullYear())}
                    value={periodYear}
                    onChange={(e) => setPeriodYear(e.target.value.replace(/\D/g, ""))}
                    aria-invalid={yearInvalid}
                    aria-describedby={yearInvalid ? "sc-year-err" : undefined}
                    className={cn(
                      "h-11 rounded-xl border-[1.5px] bg-card px-3 text-sm outline-none focus:border-primary",
                      yearInvalid ? "border-destructive" : "border-input"
                    )}
                  />
                </div>
              </div>
              {yearInvalid && (
                <span id="sc-year-err" className="-mt-1.5 text-xs font-semibold text-debit">
                  Isi 4 digit tahun, contoh 2026.
                </span>
              )}
              <Button size="lg" onClick={handleScan} disabled={!file || scanning || yearInvalid}>
                {scanning ? <Loader2 className="animate-spin" /> : <ScanLine />}
                {scanning ? "Mengunggah..." : "Mulai Scan"}
              </Button>
            </div>

            <div className="flex flex-col gap-1 rounded-[22px] border bg-card p-3.5">
              <div className="flex items-center justify-between px-1.5 pt-1 pb-2">
                <h2 className="text-base font-extrabold">Riwayat scan</h2>
                <span className="text-[13px] text-muted-foreground">{jobs ? `${jobs.length} file` : ""}</span>
              </div>
              {jobs === null ? (
                [0, 1, 2].map((i) => <div key={i} className="m-1.5 h-14 animate-pulse rounded-[14px] bg-muted" />)
              ) : jobs.length === 0 ? (
                <p className="rounded-[14px] bg-surface-2 p-4 text-sm text-muted-foreground">Belum ada scan.</p>
              ) : (
                <div className="flex max-h-[520px] flex-col gap-1 overflow-y-auto">
                  {jobs.map((job) => {
                    const badge = bankBadge(job.bank_name);
                    const selected = selectedJob?.id === job.id;
                    const active = isActiveJob(job.status);
                    return (
                      <div
                        key={job.id}
                        className={cn(
                          "flex flex-col gap-2 rounded-[14px] p-3",
                          selected ? "bg-secondary outline-2 outline-primary" : active ? "bg-surface-2" : "hover:bg-surface-2"
                        )}
                      >
                        <div className="flex items-center gap-2.5">
                          <button
                            type="button"
                            onClick={() => selectJob(job)}
                            aria-current={selected ? "true" : undefined}
                            className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                          >
                            <span
                              className={cn(
                                "flex size-9 shrink-0 items-center justify-center rounded-[10px] text-[10px] font-extrabold",
                                badge.className
                              )}
                            >
                              {badge.short}
                            </span>
                            <span className="flex min-w-0 flex-1 flex-col">
                              <strong className="truncate text-sm">{job.file_name || `${bankLabel(job.bank_name)} rekening koran`}</strong>
                              <span className={cn("truncate text-xs", job.status === "failed" ? "font-semibold text-debit" : "text-muted-foreground")}>
                                {job.status === "failed"
                                  ? job.error_message || "Gagal diproses"
                                  : [
                                      job.total_pages ? `${job.total_pages} hal` : null,
                                      job.status === "completed" ? `${job.result_count} transaksi` : null,
                                      job.period_year ? String(job.period_year) : null,
                                      shortWhen(job.created_at),
                                    ]
                                      .filter(Boolean)
                                      .join(" · ")}
                              </span>
                            </span>
                          </button>
                          <StatusChip job={job} />
                          <DropdownMenu>
                            <DropdownMenuTrigger
                              aria-label={`Opsi scan ${job.file_name || ""}`}
                              className="flex size-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted"
                            >
                              <MoreVertical className="size-4" />
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end" className="w-48">
                              {job.status === "completed" && (
                                <DropdownMenuItem onClick={() => handleExport(job)}>
                                  <Download />
                                  Ekspor Excel
                                </DropdownMenuItem>
                              )}
                              <DropdownMenuItem variant="destructive" onClick={() => setDeleteTarget(job)}>
                                <Trash2 />
                                Hapus…
                              </DropdownMenuItem>
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </div>
                        {active && (
                          <div className="flex items-center gap-2.5">
                            <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-[#DCE7FD] dark:bg-secondary">
                              <span className="block h-full rounded-full bg-primary transition-[width] duration-500" style={{ width: `${progressPct(job)}%` }} />
                            </span>
                            <span className="text-xs font-bold text-[#1B4FBF] tnum dark:text-secondary-foreground">
                              {job.status === "queued" ? "Antrean" : `Hal ${job.processed_pages}/${job.total_pages ?? "?"}`}
                            </span>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {/* Right column: results */}
          <section className="flex min-h-[420px] min-w-0 flex-[999_1_520px] flex-col overflow-hidden rounded-[22px] border bg-card">
            {!selectedJob ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-3 p-10 text-center">
                <span className="flex size-16 items-center justify-center rounded-2xl bg-secondary text-primary">
                  <ScanLine className="size-8" />
                </span>
                <h2 className="text-lg font-extrabold">Belum ada scan yang dipilih</h2>
                <p className="max-w-sm text-sm text-muted-foreground">
                  Unggah PDF rekening koran di kiri, atau pilih dari riwayat untuk meninjau transaksinya.
                </p>
              </div>
            ) : (
              <>
                <div className="flex flex-wrap items-center gap-3 border-b px-5 py-[18px]">
                  <div className="flex min-w-0 flex-[1_1_220px] flex-col gap-0.5">
                    <h2 className="truncate text-lg font-extrabold">
                      {bankLabel(selectedJob.bank_name)}
                      {selectedJob.period_year ? ` · ${selectedJob.period_year}` : ""}
                    </h2>
                    <span className="truncate text-[13px] text-muted-foreground">
                      {selectedJob.file_name || "Rekening koran"}
                      {selectedJob.total_pages ? ` · ${selectedJob.total_pages} halaman` : ""}
                    </span>
                  </div>
                  {selectedJob.status === "completed" && results.length > 0 && (
                    <Button variant="success" onClick={() => handleExport(selectedJob)} disabled={exporting}>
                      {exporting ? <Loader2 className="animate-spin" /> : <Download />}
                      Ekspor Excel
                    </Button>
                  )}
                </div>

                {loadingResults ? (
                  <div className="flex flex-1 items-center justify-center p-10">
                    <Loader2 className="size-8 animate-spin text-primary" />
                  </div>
                ) : selectedJob.status === "failed" ? (
                  <div className="flex flex-1 flex-col items-center justify-center gap-3 p-10 text-center">
                    <span className="flex size-14 items-center justify-center rounded-2xl bg-debit-soft text-debit">
                      <AlertCircle className="size-7" />
                    </span>
                    <h3 className="text-base font-extrabold text-debit">Scan gagal</h3>
                    <p className="max-w-md text-sm text-muted-foreground">
                      {selectedJob.error_message || "Terjadi kesalahan saat memproses PDF."}
                    </p>
                    <Button variant="outline" onClick={() => setDeleteTarget(selectedJob)}>
                      <Trash2 />
                      Hapus dari riwayat
                    </Button>
                  </div>
                ) : isActiveJob(selectedJob.status) ? (
                  <div className="flex flex-1 flex-col items-center justify-center p-10 text-center">
                    <Loader2 className="mb-4 size-10 animate-spin text-primary" />
                    <h3 className="text-base font-extrabold">
                      {selectedJob.status === "queued" ? "Menunggu antrean..." : "Sedang mengekstrak transaksi..."}
                    </h3>
                    <div className="mt-4 h-2 w-64 max-w-full overflow-hidden rounded-full bg-[#DCE7FD] dark:bg-secondary">
                      <div className="h-full rounded-full bg-primary transition-[width] duration-500" style={{ width: `${progressPct(selectedJob)}%` }} />
                    </div>
                    <p className="mt-2 text-sm font-bold text-[#1B4FBF] tnum dark:text-secondary-foreground">
                      Halaman {selectedJob.processed_pages} / {selectedJob.total_pages ?? "?"}
                    </p>
                    <p className="mt-4 max-w-sm text-[13px] text-muted-foreground">
                      Proses berjalan di server. Anda boleh pindah halaman atau menutup tab, hasilnya tetap tersimpan.
                    </p>
                  </div>
                ) : results.length === 0 ? (
                  <div className="flex flex-1 flex-col items-center justify-center gap-2 p-10 text-center">
                    <FileText className="size-10 text-muted-foreground/50" />
                    <h3 className="text-base font-bold text-muted-foreground">Tidak ada transaksi yang terdeteksi</h3>
                  </div>
                ) : (
                  <>
                    <div className="grid grid-cols-2 gap-3 px-5 py-[18px] xl:grid-cols-4">
                      <div className="flex flex-col gap-1 rounded-[14px] bg-surface-2 p-3.5">
                        <span className="text-xs font-bold text-muted-foreground">TRANSAKSI</span>
                        <strong className="text-[22px] tnum">{results.length}</strong>
                      </div>
                      <div className="flex min-w-0 flex-col gap-1 rounded-[14px] bg-[#FFF4F2] p-3.5 dark:bg-debit-soft">
                        <span className="text-xs font-bold text-debit">TOTAL DEBIT</span>
                        <strong className="truncate text-lg text-debit tnum sm:text-xl">{money(totalDebit, 0)}</strong>
                      </div>
                      <div className="flex min-w-0 flex-col gap-1 rounded-[14px] bg-[#EEFAF3] p-3.5 dark:bg-credit-soft">
                        <span className="text-xs font-bold text-credit">TOTAL KREDIT</span>
                        <strong className="truncate text-lg text-credit tnum sm:text-xl">{money(totalKredit, 0)}</strong>
                      </div>
                      <div className={cn("flex flex-col gap-1 rounded-[14px] p-3.5", mismatchCount ? "bg-[#FFF8E1] dark:bg-warn-soft" : "bg-[#EEFAF3] dark:bg-credit-soft")}>
                        <span className={cn("text-xs font-bold", mismatchCount ? "text-warn" : "text-credit")}>CEK SALDO</span>
                        <strong className={cn("text-base", mismatchCount ? "text-warn" : "text-credit")}>
                          {mismatchCount ? `${mismatchCount} baris perlu dicek` : "Saldo konsisten"}
                        </strong>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 px-5 pb-3.5">
                      {(
                        [
                          ["all", `Semua · ${results.length}`],
                          ["check", `Perlu dicek · ${mismatchCount}`],
                          ["corrected", `Dikoreksi · ${correctedCount}`],
                        ] as [Filter, string][]
                      ).map(([key, label]) => (
                        <button
                          key={key}
                          type="button"
                          aria-pressed={filter === key}
                          onClick={() => setFilter(key)}
                          className={cn(
                            "h-9 rounded-full px-3.5 text-[13px] font-bold",
                            filter === key
                              ? "bg-navy text-white"
                              : key === "check" && mismatchCount
                                ? "border border-[#F5D08A] bg-[#FFF8E1] text-warn dark:border-warn/30 dark:bg-warn-soft"
                                : "border bg-card font-semibold text-[#334155] dark:text-foreground"
                          )}
                        >
                          {label}
                        </button>
                      ))}
                      {ocrCount > 0 && (
                        <span className={cn("inline-flex items-center gap-1.5 text-xs font-semibold text-muted-foreground", aiCount === 0 && "ml-auto")} title="Halaman tanpa teks (hasil scan/foto) dibaca dengan OCR">
                          <ScanText className="size-3.5 text-primary" />
                          {ocrCount} baris dari halaman scan
                        </span>
                      )}
                      {aiCount > 0 && (
                        <span className="ml-auto inline-flex items-center gap-1.5 text-xs font-semibold text-muted-foreground" title="Halaman yang tidak lolos validasi parser dibaca ulang oleh AI">
                          <Sparkles className="size-3.5 text-[#6127B5]" />
                          {aiCount} baris dibaca AI
                        </span>
                      )}
                    </div>

                    {/* Desktop table */}
                    <div className="hidden overflow-x-auto md:block">
                      <div className="min-w-[760px]">
                        <div className="grid grid-cols-[48px_100px_minmax(0,1fr)_140px_140px_150px_44px] gap-3 border-y bg-surface-2 px-5 py-2.5 text-xs font-bold text-muted-foreground">
                          <span>No</span>
                          <span>Tanggal</span>
                          <span>Keterangan</span>
                          <span className="text-right">Debit</span>
                          <span className="text-right">Kredit</span>
                          <span className="text-right">Saldo</span>
                          <span />
                        </div>
                        {visible.map(({ row, index }) => (
                          <div
                            key={row.id}
                            className={cn(
                              "grid grid-cols-[48px_100px_minmax(0,1fr)_140px_140px_150px_44px] items-center gap-3 border-b border-border/60 px-5 py-2.5 text-sm",
                              row.balance_ok === false ? "bg-[#FFFBEB] dark:bg-warn-soft" : ""
                            )}
                          >
                            <span className="text-muted-foreground tnum">{index + 1}</span>
                            <span className="tnum">{ddmmyyyy(row.tanggal)}</span>
                            <RowDescription row={row} />
                            <span className="text-right text-debit tnum">{toNum(row.debit) ? money(row.debit) : "–"}</span>
                            <span className="text-right text-credit tnum">{toNum(row.kredit) ? money(row.kredit) : "–"}</span>
                            <span className="text-right font-semibold tnum">{toNum(row.saldo) !== null ? money(row.saldo) : "–"}</span>
                            <button
                              type="button"
                              aria-label={`Koreksi baris ${index + 1}`}
                              onClick={() => setEditRow(row)}
                              className="flex size-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground"
                            >
                              <Pencil className="size-[15px]" />
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>

                    {/* Mobile cards */}
                    <div className="flex flex-col gap-2 px-3 pb-4 md:hidden">
                      {visible.map(({ row, index }) => (
                        <button
                          key={row.id}
                          type="button"
                          onClick={() => setEditRow(row)}
                          className={cn(
                            "flex flex-col gap-1.5 rounded-[14px] border p-3 text-left",
                            row.balance_ok === false ? "border-[#F5D08A] bg-[#FFFBEB] dark:bg-warn-soft" : "bg-card"
                          )}
                        >
                          <span className="flex items-center justify-between text-xs text-muted-foreground tnum">
                            <span>
                              #{index + 1} · {ddmmyyyy(row.tanggal)}
                            </span>
                            <Pencil className="size-3.5" />
                          </span>
                          <RowDescription row={row} />
                          <span className="flex items-baseline justify-between gap-2 text-sm tnum">
                            {toNum(row.kredit) ? (
                              <span className="font-bold text-credit">+{money(row.kredit)}</span>
                            ) : toNum(row.debit) ? (
                              <span className="font-bold text-debit">−{money(row.debit)}</span>
                            ) : (
                              <span />
                            )}
                            <span className="text-xs text-muted-foreground">Saldo {money(row.saldo)}</span>
                          </span>
                        </button>
                      ))}
                    </div>
                    {visible.length === 0 && (
                      <p className="px-5 py-8 text-center text-sm text-muted-foreground">Tidak ada baris untuk filter ini.</p>
                    )}
                  </>
                )}
              </>
            )}
          </section>
        </div>
      </div>

      <EditRowDialog
        row={editRow}
        onClose={() => setEditRow(null)}
        onSaved={() => {
          setEditRow(null);
          toast("Baris dikoreksi. Saldo dicek ulang.", "success");
          if (selectedJob) loadResults(selectedJob.id, true);
        }}
      />

      <ConfirmDialog
        open={!!deleteTarget}
        onOpenChange={(o) => !o && setDeleteTarget(null)}
        title="Hapus hasil scan?"
        description={
          <>
            Riwayat scan <strong className="text-foreground">{deleteTarget?.file_name || bankLabel(deleteTarget?.bank_name)}</strong> dan
            semua transaksinya akan dihapus permanen.
          </>
        }
        confirmLabel="Hapus"
        destructive
        busy={deleting}
        onConfirm={handleDelete}
      />
    </div>
  );
}

function RowDescription({ row }: { row: OCRResult }) {
  return (
    <span className="flex min-w-0 flex-col gap-[3px]">
      <span className="truncate" title={row.keterangan || ""}>
        {row.keterangan || "–"}
      </span>
      {(row.balance_ok === false || row.is_corrected || row.source === "cloud_llm" || row.source === "local_llm" || row.source === "ocr") && (
        <span className="flex flex-wrap gap-1">
          {row.balance_ok === false && (
            <span className="rounded-md bg-warn-soft px-[7px] py-0.5 text-[11px] font-bold text-warn">Saldo tidak cocok, cek angka baris ini</span>
          )}
          {row.is_corrected && (
            <span className="rounded-md bg-secondary px-[7px] py-0.5 text-[11px] font-bold text-secondary-foreground">Dikoreksi manual</span>
          )}
          {!row.is_corrected && (row.source === "cloud_llm" || row.source === "local_llm") && (
            <span className="rounded-md bg-[#F1E8FF] px-[7px] py-0.5 text-[11px] font-bold text-[#6127B5] dark:bg-[#6127B5]/20 dark:text-[#D8C2FF]">
              {row.source === "local_llm" ? "AI lokal" : "AI cloud"}
            </span>
          )}
          {!row.is_corrected && row.source === "ocr" && (
            <span className="rounded-md bg-primary/10 px-[7px] py-0.5 text-[11px] font-bold text-primary">Hasil scan</span>
          )}
        </span>
      )}
    </span>
  );
}

function EditRowDialog({ row, onClose, onSaved }: { row: OCRResult | null; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [form, setForm] = useState({ tanggal: "", keterangan: "", debit: "", kredit: "", saldo: "" });
  const [saving, setSaving] = useState(false);
  const [lastId, setLastId] = useState<string | null>(null);

  // Load the row into the form when a different row is opened
  if (row && row.id !== lastId) {
    setLastId(row.id);
    setForm({
      tanggal: row.tanggal?.slice(0, 10) ?? "",
      keterangan: row.keterangan ?? "",
      debit: row.debit ?? "",
      kredit: row.kredit ?? "",
      saldo: row.saldo ?? "",
    });
  }

  const num = (v: string) => {
    const t = v.trim().replace(/\s/g, "");
    if (!t) return null;
    // Accept "1.500.000,50" as well as "1500000.50"
    const normalized = /,\d{1,2}$/.test(t) ? t.replace(/\./g, "").replace(",", ".") : t.replace(/,/g, "");
    return normalized;
  };
  const invalid = (["debit", "kredit", "saldo"] as const).filter((k) => {
    const n = num(form[k]);
    return n !== null && Number.isNaN(Number(n));
  });

  const save = async () => {
    if (!row || invalid.length) return;
    setSaving(true);
    try {
      await api.patch(`/ocr/results/${row.id}`, {
        tanggal: form.tanggal || null,
        keterangan: form.keterangan.trim() || null,
        debit: num(form.debit),
        kredit: num(form.kredit),
        saldo: num(form.saldo),
      });
      onSaved();
    } catch (e) {
      toast(errorMessage(e, "Gagal menyimpan koreksi."), "error");
    } finally {
      setSaving(false);
    }
  };

  const field = (key: keyof typeof form, label: string, extra?: React.InputHTMLAttributes<HTMLInputElement>) => (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={`edit-${key}`} className="text-sm font-semibold">
        {label}
      </label>
      <Input
        id={`edit-${key}`}
        value={form[key]}
        onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))}
        aria-invalid={invalid.includes(key as "debit") || undefined}
        className="tnum"
        {...extra}
      />
    </div>
  );

  return (
    <Dialog open={!!row} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            save();
          }}
          className="flex flex-col gap-4"
        >
          <DialogTitle className="text-xl font-extrabold">Koreksi baris</DialogTitle>
          {row?.balance_ok === false && (
            <p className="rounded-xl bg-warn-soft px-3 py-2 text-[13px] font-semibold text-warn">
              Saldo baris ini tidak cocok dengan baris sebelumnya. Bandingkan angka dengan PDF aslinya.
            </p>
          )}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {field("tanggal", "Tanggal", { type: "date" })}
            {field("saldo", "Saldo", { inputMode: "decimal" })}
            <div className="sm:col-span-2">{field("keterangan", "Keterangan")}</div>
            {field("debit", "Debit (uang keluar)", { inputMode: "decimal" })}
            {field("kredit", "Kredit (uang masuk)", { inputMode: "decimal" })}
          </div>
          {invalid.length > 0 && <p className="text-xs font-semibold text-debit">Angka tidak valid: {invalid.join(", ")}.</p>}
          <div className="grid grid-cols-2 gap-3 pt-1">
            <Button type="button" variant="outline" onClick={onClose} disabled={saving}>
              Batal
            </Button>
            <Button type="submit" disabled={saving || invalid.length > 0}>
              {saving ? "Menyimpan..." : "Simpan koreksi"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export default function ScannerPage() {
  return (
    <Suspense>
      <ScannerPageInner />
    </Suspense>
  );
}
