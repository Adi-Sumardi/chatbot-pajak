const MONTHS = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];

/** "10.42" today, "Kemarin", "28 Nov" this year, "28 Nov 2025" otherwise. */
export function shortWhen(iso: string): string {
  const d = new Date(iso);
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const day = 86_400_000;
  if (d.getTime() >= startOfToday) {
    return `${String(d.getHours()).padStart(2, "0")}.${String(d.getMinutes()).padStart(2, "0")}`;
  }
  if (d.getTime() >= startOfToday - day) return "Kemarin";
  const base = `${d.getDate()} ${MONTHS[d.getMonth()]}`;
  return d.getFullYear() === now.getFullYear() ? base : `${base} ${d.getFullYear()}`;
}

/** Group label for conversation lists. */
export function dayGroup(iso: string): string {
  const d = new Date(iso).getTime();
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const day = 86_400_000;
  if (d >= startOfToday) return "HARI INI";
  if (d >= startOfToday - day) return "KEMARIN";
  if (d >= startOfToday - 7 * day) return "7 HARI TERAKHIR";
  if (d >= startOfToday - 30 * day) return "30 HARI TERAKHIR";
  return "LEBIH LAMA";
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1).replace(".", ",")} MB`;
}

export function formatRupiah(n: number | string | null | undefined, withPrefix = false): string {
  const v = typeof n === "string" ? parseFloat(n) : n;
  if (v === null || v === undefined || Number.isNaN(v)) return "–";
  const s = v.toLocaleString("id-ID", { minimumFractionDigits: 0, maximumFractionDigits: 2 });
  return withPrefix ? `Rp ${s}` : s;
}

export function greeting(date = new Date()): string {
  const h = date.getHours();
  if (h < 11) return "Selamat pagi";
  if (h < 15) return "Selamat siang";
  if (h < 18) return "Selamat sore";
  return "Selamat malam";
}

export function longDate(date = new Date()): string {
  return date.toLocaleDateString("id-ID", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
}
