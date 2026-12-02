export interface OCRJob {
  id: string;
  bank_name: string | null;
  period_month: number | null;
  period_year: number | null;
  status: "queued" | "processing" | "completed" | "failed" | string;
  error_message: string | null;
  total_pages: number | null;
  processed_pages: number;
  ai_model: string;
  created_at: string;
  started_at: string | null;
  completed_at: string | null;
  file_name: string | null;
  result_count: number;
}

export interface OCRResult {
  id: string;
  page_number: number | null;
  row_number: number;
  tanggal: string | null;
  keterangan: string | null;
  debit: string | null;
  kredit: string | null;
  saldo: string | null;
  is_corrected: boolean;
  source: string | null;
  balance_ok: boolean | null;
}

export function isActiveJob(status: string) {
  return status === "queued" || status === "processing";
}

export function progressPct(job: Pick<OCRJob, "total_pages" | "processed_pages">) {
  return job.total_pages ? Math.min(100, Math.round((job.processed_pages / job.total_pages) * 100)) : 0;
}
