"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight, BarChart3, MessageSquare, Plus, ScanLine, Send, Sparkles, Upload } from "lucide-react";
import api from "@/lib/api";
import { useAuth } from "@/lib/auth-context";
import { bankBadge } from "@/lib/banks";
import { greeting, longDate, shortWhen } from "@/lib/format";
import { isActiveJob, progressPct, type OCRJob } from "@/lib/ocr-types";
import type { Conversation } from "@/lib/hooks/useChat";
import { cn } from "@/lib/utils";

const SUGGESTIONS = [
  "Tarif PPN 2026",
  "Hitung PPh 21 metode TER",
  "Kapan batas lapor SPT Masa?",
  "Objek PPh 23 jasa",
];

function askHref(q: string) {
  return `/chat?q=${encodeURIComponent(q)}`;
}

export default function BerandaPage() {
  const { user } = useAuth();
  const router = useRouter();
  const [question, setQuestion] = useState("");
  const [convs, setConvs] = useState<Conversation[] | null>(null);
  const [jobs, setJobs] = useState<OCRJob[] | null>(null);
  const firstName = (user?.full_name || "").split(" ")[0];

  useEffect(() => {
    api.get("/chat/conversations").then((r) => setConvs(r.data.slice(0, 4))).catch(() => setConvs([]));
    api.get("/ocr/jobs").then((r) => setJobs(r.data.slice(0, 3))).catch(() => setJobs([]));
  }, []);

  // Keep running scans moving on the home screen too
  useEffect(() => {
    if (!jobs?.some((j) => isActiveJob(j.status))) return;
    const t = setInterval(() => {
      api.get("/ocr/jobs").then((r) => setJobs(r.data.slice(0, 3))).catch(() => {});
    }, 3000);
    return () => clearInterval(t);
  }, [jobs]);

  const ask = (e: React.FormEvent) => {
    e.preventDefault();
    if (question.trim()) router.push(askHref(question.trim()));
  };

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex max-w-[1180px] flex-col gap-7 px-4 py-6 sm:px-8 sm:py-8 lg:px-9">
        <header className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-col gap-1">
            <span className="text-sm text-muted-foreground">{longDate()}</span>
            <h1 className="text-[26px] font-extrabold tracking-tight sm:text-[32px]">
              {greeting()}
              {firstName ? `, ${firstName}` : ""}
            </h1>
          </div>
          <Link
            href="/chat?new=1"
            className="flex h-11 items-center gap-2 rounded-xl bg-primary px-[18px] text-sm font-bold text-white hover:bg-primary/90"
          >
            <Plus className="size-[18px]" />
            Percakapan baru
          </Link>
        </header>

        <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <div className="flex min-h-[230px] flex-col gap-[18px] rounded-3xl bg-primary p-6 text-white sm:col-span-2 sm:p-[26px]">
            <div className="flex items-center gap-2.5">
              <span className="flex size-10 items-center justify-center rounded-xl bg-white/[0.18]">
                <Sparkles className="size-[22px]" />
              </span>
              <span className="text-[13px] font-bold tracking-[0.08em]">CHAT AI PAJAK</span>
            </div>
            <h2 className="text-[22px] font-extrabold leading-tight tracking-tight sm:text-[26px]">
              Tanyakan apa saja soal pajak Indonesia
            </h2>
            <div className="flex-1" />
            <form onSubmit={ask} className="flex items-center gap-2.5 rounded-2xl bg-white py-1.5 pr-1.5 pl-4">
              <label htmlFor="home-ask" className="sr-only">
                Pertanyaan pajak
              </label>
              <input
                id="home-ask"
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                placeholder="Berapa PPh 21 untuk gaji Rp 12 juta/bulan?"
                className="min-w-0 flex-1 bg-transparent text-[15px] text-[#0F1B2D] outline-none placeholder:text-[#5A6A80]"
              />
              <button
                type="submit"
                aria-label="Kirim pertanyaan"
                className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-[#0B2545] text-white"
              >
                <Send className="size-[18px]" />
              </button>
            </form>
          </div>

          <Link
            href="/scanner"
            className="flex min-h-[200px] flex-col gap-3.5 rounded-3xl bg-navy p-6 text-white transition-transform hover:-translate-y-0.5 sm:min-h-[230px] sm:p-[26px]"
          >
            <span className="flex size-10 items-center justify-center rounded-xl bg-gold/[0.18] text-gold">
              <ScanLine className="size-[22px]" />
            </span>
            <h2 className="text-[21px] font-extrabold leading-tight">Scan rekening koran</h2>
            <span className="text-sm leading-normal text-navy-muted">PDF dari 10 bank jadi tabel Excel siap rekonsiliasi.</span>
            <div className="flex-1" />
            <span className="inline-flex items-center gap-2 text-sm font-bold text-gold">
              Mulai scan
              <ArrowRight className="size-[18px]" />
            </span>
          </Link>

          <Link
            href="/documents"
            className="flex min-h-[200px] flex-col gap-3.5 rounded-3xl bg-gold p-6 text-[#0F1B2D] transition-transform hover:-translate-y-0.5 sm:min-h-[230px] sm:p-[26px]"
          >
            <span className="flex size-10 items-center justify-center rounded-xl bg-[#0F1B2D]/10">
              <Upload className="size-[22px]" />
            </span>
            <h2 className="text-[21px] font-extrabold leading-tight">Unggah dokumen</h2>
            <span className="text-sm leading-normal text-[#3B2A00]">
              Faktur, bukti potong, SPT. Teksnya bisa ditanyakan ke AI.
            </span>
            <div className="flex-1" />
            <span className="inline-flex items-center gap-2 text-sm font-bold">
              Buka Dokumen
              <ArrowRight className="size-[18px]" />
            </span>
          </Link>
        </section>

        <section className="flex flex-wrap items-center gap-2.5">
          <span className="mr-1 text-[13px] font-bold text-muted-foreground">Coba tanyakan:</span>
          {SUGGESTIONS.map((s) => (
            <Link
              key={s}
              href={askHref(s)}
              className="flex h-10 items-center rounded-full border border-[#D6E2FB] bg-card px-4 text-sm font-semibold text-[#13315C] hover:bg-secondary dark:border-border dark:text-secondary-foreground"
            >
              {s}
            </Link>
          ))}
        </section>

        <section className="grid grid-cols-1 gap-4 xl:grid-cols-2">
          <div className="flex min-w-0 flex-col gap-1.5 rounded-[22px] border bg-card p-[22px]">
            <div className="flex items-center justify-between pb-2">
              <h2 className="text-lg font-extrabold">Lanjutkan percakapan</h2>
              <Link href="/chat" className="text-sm font-bold text-primary">
                Lihat semua
              </Link>
            </div>
            {convs === null ? (
              <ListSkeleton />
            ) : convs.length === 0 ? (
              <EmptyLine text="Belum ada percakapan. Mulai dengan pertanyaan di atas." />
            ) : (
              convs.map((c) => (
                <Link
                  key={c.id}
                  href={`/chat?c=${c.id}`}
                  className="flex items-center gap-3.5 rounded-[14px] p-3 hover:bg-surface-2"
                >
                  <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-secondary text-primary">
                    <MessageSquare className="size-[18px]" />
                  </span>
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <strong className="truncate text-[15px]">{c.title || "Percakapan baru"}</strong>
                    <span className="truncate text-[13px] text-muted-foreground">
                      {c.ai_model === "openai" ? "OpenAI" : "Claude"}
                    </span>
                  </span>
                  <span className="shrink-0 text-xs text-muted-foreground">{shortWhen(c.updated_at)}</span>
                </Link>
              ))
            )}
          </div>

          <div className="flex min-w-0 flex-col gap-1.5 rounded-[22px] border bg-card p-[22px]">
            <div className="flex items-center justify-between pb-2">
              <h2 className="text-lg font-extrabold">Scan terbaru</h2>
              <Link href="/scanner" className="text-sm font-bold text-primary">
                Buka Scanner
              </Link>
            </div>
            {jobs === null ? (
              <ListSkeleton />
            ) : jobs.length === 0 ? (
              <EmptyLine text="Belum ada scan. Unggah PDF rekening koran di Scanner." />
            ) : (
              jobs.map((j) => <JobLine key={j.id} job={j} />)
            )}
          </div>
        </section>

        <section className="flex flex-wrap items-center gap-4 rounded-[20px] border border-dashed border-input bg-card px-[22px] py-[18px]">
          <span className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-[#FFF4D6] text-[#9A6700] dark:bg-warn-soft dark:text-warn">
            <BarChart3 className="size-[18px]" />
          </span>
          <div className="flex min-w-[240px] flex-1 flex-col gap-0.5">
            <strong className="text-[15px]">Laporan rekap PPh 21, PPh 23 &amp; PPN sedang disiapkan</strong>
            <span className="text-sm text-muted-foreground">Dibuat otomatis dari dokumen &amp; hasil scan Anda.</span>
          </div>
          <Link
            href="/reports"
            className="flex h-10 items-center rounded-xl bg-muted px-4 text-sm font-bold hover:bg-muted/70"
          >
            Lihat pratinjau
          </Link>
        </section>
      </div>
    </div>
  );
}

function JobLine({ job }: { job: OCRJob }) {
  const badge = bankBadge(job.bank_name);
  const active = isActiveJob(job.status);
  return (
    <Link
      href={`/scanner?job=${job.id}`}
      className={cn("flex items-center gap-3.5 rounded-[14px] p-3 hover:bg-surface-2", active && "bg-surface-2")}
    >
      <span
        className={cn(
          "flex size-10 shrink-0 items-center justify-center rounded-xl text-[11px] font-extrabold",
          badge.className
        )}
      >
        {badge.short}
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-1.5">
        <strong className="truncate text-[15px]">{job.file_name || "Rekening koran"}</strong>
        {active ? (
          <span className="flex items-center gap-2.5">
            <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-[#DCE7FD] dark:bg-secondary">
              <span className="block h-full rounded-full bg-primary transition-[width]" style={{ width: `${progressPct(job)}%` }} />
            </span>
            <span className="text-xs font-bold text-[#1B4FBF] dark:text-secondary-foreground tnum">
              {job.status === "queued" ? "Antrean" : `Hal ${job.processed_pages}/${job.total_pages ?? "?"}`}
            </span>
          </span>
        ) : job.status === "failed" ? (
          <span className="truncate text-[13px] text-debit">{job.error_message || "Gagal diproses"}</span>
        ) : (
          <span className="text-[13px] text-muted-foreground">
            {job.result_count} transaksi · {shortWhen(job.created_at)}
          </span>
        )}
      </span>
      {job.status === "completed" && (
        <span className="shrink-0 rounded-full bg-credit-soft px-2.5 py-1 text-xs font-bold text-credit">Selesai</span>
      )}
      {job.status === "failed" && (
        <span className="shrink-0 rounded-full bg-debit-soft px-2.5 py-1 text-xs font-bold text-debit">Gagal</span>
      )}
    </Link>
  );
}

function ListSkeleton() {
  return (
    <div className="flex flex-col gap-2" aria-hidden="true">
      {[0, 1, 2].map((i) => (
        <div key={i} className="flex items-center gap-3.5 p-3">
          <span className="size-10 animate-pulse rounded-xl bg-muted" />
          <span className="flex flex-1 flex-col gap-2">
            <span className="h-3.5 w-2/3 animate-pulse rounded bg-muted" />
            <span className="h-3 w-1/3 animate-pulse rounded bg-muted" />
          </span>
        </div>
      ))}
    </div>
  );
}

function EmptyLine({ text }: { text: string }) {
  return <p className="rounded-[14px] bg-surface-2 p-4 text-sm text-muted-foreground">{text}</p>;
}
