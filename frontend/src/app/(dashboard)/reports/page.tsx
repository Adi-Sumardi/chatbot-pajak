import Link from "next/link";
import { ArrowRight, ScanLine } from "lucide-react";

const PLANNED = [
  {
    badge: "21",
    tone: "bg-secondary text-primary",
    title: "PPh 21",
    text: "Rekap pemotongan karyawan per masa, metode TER & Desember.",
    source: "Sumber: bukti potong, slip gaji",
  },
  {
    badge: "23",
    tone: "bg-[#F1E8FF] text-[#6127B5] dark:bg-[#6127B5]/25 dark:text-[#D8C2FF]",
    title: "PPh 23",
    text: "Daftar pemotongan jasa, sewa, dan royalti per vendor.",
    source: "Sumber: bukti potong",
  },
  {
    badge: "PPN",
    tone: "bg-credit-soft text-credit",
    title: "PPN Masukan & Keluaran",
    text: "Kompensasi dan kurang bayar per masa pajak.",
    source: "Sumber: faktur pajak",
  },
  {
    badge: "",
    tone: "bg-[#FFF4D6] text-[#9A6700] dark:bg-warn-soft dark:text-warn",
    title: "Rekonsiliasi Bank",
    text: "Cocokkan mutasi rekening dengan faktur & bukti potong.",
    source: "Sumber: hasil Scanner OCR",
  },
];

const BARS = [55, 70, 48, 82, 64, 95];

export default function ReportsPage() {
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex max-w-[1180px] flex-col gap-[22px] px-4 py-6 sm:px-8 sm:py-7">
        <section className="flex flex-wrap items-center gap-7 rounded-[26px] bg-navy p-6 text-white sm:p-8">
          <div className="flex min-w-[260px] flex-[1_1_380px] flex-col gap-3.5">
            <span className="self-start rounded-full bg-gold px-2.5 py-[5px] text-xs font-extrabold tracking-[0.1em] text-[#0F1B2D]">
              SEGERA HADIR
            </span>
            <h1 className="text-[26px] font-extrabold leading-[1.12] tracking-tight sm:text-[34px]">
              Rekap pajak bulanan, dibuat otomatis dari dokumen Anda
            </h1>
            <p className="text-[15px] leading-relaxed text-navy-muted">
              Faktur, bukti potong, dan hasil scan rekening koran dikumpulkan jadi rekap PPh 21, PPh 23, dan PPN per masa
              pajak, siap diunduh ke Excel.
            </p>
            <div className="flex flex-wrap gap-2.5 pt-1">
              <Link
                href="/chat?q=Buatkan%20rekap%20PPN%20masukan%20dan%20keluaran%20untuk%20masa%20pajak%20ini%20dalam%20bentuk%20tabel"
                className="flex h-[46px] items-center gap-2 rounded-xl bg-gold px-[18px] text-sm font-extrabold text-[#0F1B2D] hover:bg-gold/90"
              >
                Sementara, minta rekap lewat Chat AI
                <ArrowRight className="size-[18px]" />
              </Link>
              <Link
                href="/scanner"
                className="flex h-[46px] items-center gap-2 rounded-xl border border-white/30 px-[18px] text-sm font-bold text-white hover:bg-white/10"
              >
                <ScanLine className="size-[18px]" />
                Scan rekening koran
              </Link>
            </div>
          </div>
          <div aria-hidden="true" className="flex min-w-[260px] flex-[1_1_320px] flex-col gap-3 rounded-[18px] bg-white p-[18px] text-[#0F1B2D]">
            <div className="flex items-center justify-between">
              <strong className="text-[15px]">Rekap PPN · contoh</strong>
              <span className="text-xs text-[#5A6A80]">pratinjau</span>
            </div>
            <div className="flex h-[120px] items-end gap-2.5 border-b border-[#E2E8F0] px-1">
              {BARS.map((h, i) => (
                <span
                  key={i}
                  className="flex-1 rounded-t-md"
                  style={{ height: `${h}%`, background: i === BARS.length - 1 ? "#1B5BD8" : "#B9CDF5" }}
                />
              ))}
            </div>
            <div className="flex flex-col gap-2">
              <span className="h-2.5 w-4/5 rounded-md bg-[#EEF2F7]" />
              <span className="h-2.5 w-[62%] rounded-md bg-[#EEF2F7]" />
              <span className="h-2.5 w-[70%] rounded-md bg-[#EEF2F7]" />
            </div>
          </div>
        </section>

        <h2 className="mt-1 text-xl font-extrabold">Jenis rekap yang direncanakan</h2>
        <section className="grid grid-cols-[repeat(auto-fill,minmax(240px,1fr))] gap-3.5">
          {PLANNED.map((p) => (
            <div key={p.title} className="flex flex-col gap-2.5 rounded-[20px] border bg-card p-5">
              <span className={`flex size-11 items-center justify-center rounded-xl text-[13px] font-extrabold ${p.tone}`}>
                {p.badge || <ScanLine className="size-[18px]" />}
              </span>
              <strong className="text-base">{p.title}</strong>
              <span className="text-sm leading-normal text-muted-foreground">{p.text}</span>
              <span className="text-xs font-bold text-muted-foreground">{p.source}</span>
            </div>
          ))}
        </section>
      </div>
    </div>
  );
}
