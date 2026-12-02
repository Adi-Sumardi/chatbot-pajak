"use client";

import { useEffect, useState } from "react";
import Image from "next/image";
import { useRouter } from "next/navigation";
import { AlertTriangle, ArrowRight, Eye, EyeOff, FileText, Lock, Mail, MessageSquare, ScanLine } from "lucide-react";
import { useAuth } from "@/lib/auth-context";
import { Button } from "@/components/ui/button";
import { BrandMark } from "@/components/layout/BrandMark";

const WA_ADMIN =
  "https://wa.me/6285121379697?text=Halo%2C%20saya%20ingin%20mendaftar%20akun%20Docscan%20AI%20Pajak";
const WA_RESET =
  "https://wa.me/6285121379697?text=Halo%2C%20saya%20lupa%20password%20akun%20Docscan%20AI%20Pajak";

function loginErrorMessage(err: unknown): string {
  const e = err as { response?: { status?: number }; message?: string };
  const status = e?.response?.status;
  if (status === 401) return "Email atau password salah.";
  if (status === 403) return "Akun Anda dinonaktifkan. Hubungi admin kantor Anda.";
  if (status === 429) return "Terlalu banyak percobaan. Tunggu sebentar lalu coba lagi.";
  if (!e?.response) return "Tidak dapat terhubung ke server. Periksa koneksi lalu coba lagi.";
  return "Server sedang bermasalah. Coba lagi beberapa saat lagi.";
}

const FEATURES = [
  { icon: MessageSquare, title: "Chat AI Pajak", text: "PPh, PPN, bukti potong" },
  { icon: ScanLine, title: "Scanner OCR", text: "10 bank, ekspor Excel" },
  { icon: FileText, title: "Arsip Dokumen", text: "Faktur, SPT, bukti potong" },
];

export default function LoginPage() {
  const { login, user, loading: authLoading } = useAuth();
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  // Already signed in (e.g. PWA opened on /login): go straight to the app
  useEffect(() => {
    if (!authLoading && user) router.replace("/beranda");
  }, [authLoading, user, router]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setLoading(true);
    try {
      await login(email, password);
    } catch (err) {
      setError(loginErrorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex min-h-dvh flex-wrap bg-background">
      <section className="hidden min-w-0 flex-[1_1_520px] flex-col gap-8 bg-navy px-14 py-12 text-white lg:flex">
        <BrandMark />
        <div className="flex flex-1 flex-wrap items-center gap-9">
          <div className="flex size-[280px] shrink-0 items-center justify-center overflow-hidden rounded-full bg-white">
            <Image
              src="/logo/logo-chatbot.png"
              alt="Maskot robot Docscan AI Pajak"
              width={300}
              height={300}
              priority
              className="size-[300px] object-cover"
            />
          </div>
          <div className="flex min-w-[260px] flex-1 flex-col gap-[18px]">
            <h1 className="text-[44px] font-extrabold leading-[1.08] tracking-tight">
              Tanya pajak, scan rekening, <span className="text-gold">beres dalam satu tempat.</span>
            </h1>
            <p className="text-base leading-relaxed text-navy-muted">
              Asisten AI untuk konsultan &amp; staf pajak: jawaban berbasis regulasi, dan rekening koran PDF jadi
              Excel rapi.
            </p>
          </div>
        </div>
        <div className="grid grid-cols-3 gap-3">
          {FEATURES.map((f) => (
            <div key={f.title} className="flex flex-col gap-2 rounded-2xl bg-white/[0.07] p-4">
              <f.icon className="size-[22px] text-gold" />
              <strong className="text-sm">{f.title}</strong>
              <span className="text-[13px] leading-normal text-navy-muted">{f.text}</span>
            </div>
          ))}
        </div>
      </section>

      <section className="flex min-w-0 flex-[1_1_480px] items-center justify-center px-6 py-12">
        <form onSubmit={handleSubmit} className="flex w-full max-w-[420px] flex-col gap-5" noValidate={false}>
          <div className="mb-2 flex items-center gap-4 lg:hidden">
            <div className="flex size-16 items-center justify-center overflow-hidden rounded-2xl bg-white ring-1 ring-border">
              <Image src="/logo/logo-chatbot.png" alt="" width={72} height={72} className="size-[72px] object-cover" />
            </div>
            <div className="flex flex-col gap-1 leading-none">
              <span className="text-xl font-extrabold">Docscan</span>
              <span className="text-xs font-bold tracking-[0.14em] text-[#B07D0B] dark:text-gold">AI PAJAK</span>
            </div>
          </div>

          <div className="flex flex-col gap-2">
            <h2 className="text-[30px] font-extrabold tracking-tight">Selamat datang kembali</h2>
            <p className="text-[15px] text-muted-foreground">Masuk dengan akun yang diberikan admin kantor Anda.</p>
          </div>

          {error && (
            <div
              role="alert"
              className="flex items-start gap-2.5 rounded-[14px] border border-[#F5D08A] bg-[#FFF7E6] px-3.5 py-3 text-sm leading-normal text-[#7A4B00] dark:border-warn/30 dark:bg-warn-soft dark:text-warn"
            >
              <AlertTriangle className="mt-0.5 size-[18px] shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <div className="flex flex-col gap-[7px]">
            <label htmlFor="login-email" className="text-sm font-semibold">
              Email
            </label>
            <div className="flex h-[50px] items-center gap-2.5 rounded-[14px] border-[1.5px] border-input bg-card px-3.5 focus-within:border-primary focus-within:ring-4 focus-within:ring-primary/15">
              <Mail className="size-[18px] shrink-0 text-muted-foreground" />
              <input
                id="login-email"
                type="email"
                autoComplete="email"
                required
                placeholder="nama@kantorpajak.co.id"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="min-w-0 flex-1 bg-transparent text-[15px] outline-none placeholder:text-muted-foreground"
              />
            </div>
          </div>

          <div className="flex flex-col gap-[7px]">
            <div className="flex items-baseline justify-between">
              <label htmlFor="login-pass" className="text-sm font-semibold">
                Password
              </label>
              <a href={WA_RESET} target="_blank" rel="noopener noreferrer" className="text-[13px] font-semibold text-primary hover:underline">
                Lupa password?
              </a>
            </div>
            <div className="flex h-[50px] items-center gap-2.5 rounded-[14px] border-[1.5px] border-input bg-card pr-1.5 pl-3.5 focus-within:border-primary focus-within:ring-4 focus-within:ring-primary/15">
              <Lock className="size-[18px] shrink-0 text-muted-foreground" />
              <input
                id="login-pass"
                type={showPassword ? "text" : "password"}
                autoComplete="current-password"
                required
                placeholder="Masukkan password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="min-w-0 flex-1 bg-transparent text-[15px] outline-none placeholder:text-muted-foreground"
              />
              <button
                type="button"
                aria-label={showPassword ? "Sembunyikan password" : "Tampilkan password"}
                aria-pressed={showPassword}
                onClick={() => setShowPassword((v) => !v)}
                className="flex size-10 items-center justify-center rounded-[10px] text-muted-foreground hover:bg-muted"
              >
                {showPassword ? <EyeOff className="size-[18px]" /> : <Eye className="size-[18px]" />}
              </button>
            </div>
          </div>

          <Button type="submit" size="lg" className="h-[52px] text-base" disabled={loading}>
            {loading ? "Memproses..." : "Masuk"}
            {!loading && <ArrowRight />}
          </Button>

          <div className="flex items-center gap-3 text-[13px] text-muted-foreground">
            <span className="h-px flex-1 bg-border" />
            belum punya akun?
            <span className="h-px flex-1 bg-border" />
          </div>

          <a
            href={WA_ADMIN}
            target="_blank"
            rel="noopener noreferrer"
            className="flex h-12 items-center justify-center gap-2.5 rounded-[14px] border-[1.5px] border-input bg-card text-[15px] font-bold hover:bg-muted"
          >
            <MessageSquare className="size-[18px] text-[#0B7A43]" />
            Minta akses via WhatsApp Admin
          </a>
        </form>
      </section>
    </div>
  );
}
