"use client";

import { useState } from "react";
import { Check, LogOut, Lock, Monitor, Sun, UserRound } from "lucide-react";
import api from "@/lib/api";
import { useAuth } from "@/lib/auth-context";
import { initials, roleLabel } from "@/lib/roles";
import { applyTheme, getTheme, type ThemeChoice } from "@/lib/theme";
import { cn } from "@/lib/utils";
import { errorMessage, useToast } from "@/components/common/Toast";
import { LogoutDialog } from "@/components/layout/LogoutDialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

const SECTIONS = [
  { id: "profil", label: "Profil", icon: UserRound },
  { id: "keamanan", label: "Keamanan", icon: Lock },
  { id: "tampilan", label: "Tampilan", icon: Sun },
  { id: "sesi", label: "Keluar", icon: LogOut },
];

function strength(pw: string): { score: number; label: string } {
  let s = 0;
  if (pw.length >= 8) s++;
  if (pw.length >= 12) s++;
  if (/[a-zA-Z]/.test(pw) && /\d/.test(pw)) s++;
  if (/[^a-zA-Z0-9]/.test(pw) || (/[a-z]/.test(pw) && /[A-Z]/.test(pw))) s++;
  return { score: s, label: ["Terlalu lemah", "Lemah", "Cukup", "Kuat", "Sangat kuat"][s] };
}

export default function SettingsPage() {
  const { user, refreshUser } = useAuth();
  const toast = useToast();

  const [fullName, setFullName] = useState(user?.full_name || "");
  const [kantorPajak, setKantorPajak] = useState(user?.kantor_pajak || "");
  const [profileSaving, setProfileSaving] = useState(false);
  const [profileSaved, setProfileSaved] = useState(false);

  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [passwordSaving, setPasswordSaving] = useState(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);

  const [theme, setTheme] = useState<ThemeChoice>(() => (typeof window === "undefined" ? "light" : getTheme()));
  const [logoutOpen, setLogoutOpen] = useState(false);

  const profileDirty = fullName.trim() !== (user?.full_name || "") || kantorPajak.trim() !== (user?.kantor_pajak || "");
  const pw = strength(newPassword);
  const pwTooShort = newPassword.length > 0 && newPassword.length < 8;
  const pwMismatch = confirmPassword.length > 0 && confirmPassword !== newPassword;
  const canChangePw = !!currentPassword && newPassword.length >= 8 && confirmPassword === newPassword && !passwordSaving;

  const saveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!fullName.trim()) return;
    setProfileSaving(true);
    try {
      await api.patch("/auth/me", { full_name: fullName.trim(), kantor_pajak: kantorPajak.trim() || null });
      await refreshUser();
      setProfileSaved(true);
      setTimeout(() => setProfileSaved(false), 2500);
    } catch (err) {
      toast(errorMessage(err, "Gagal menyimpan profil."), "error");
    } finally {
      setProfileSaving(false);
    }
  };

  const changePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canChangePw) return;
    setPasswordSaving(true);
    setPasswordError(null);
    try {
      await api.post("/auth/me/password", { current_password: currentPassword, new_password: newPassword });
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      toast("Password berhasil diubah.", "success");
    } catch (err) {
      setPasswordError(errorMessage(err, "Gagal mengubah password."));
    } finally {
      setPasswordSaving(false);
    }
  };

  const pickTheme = (t: ThemeChoice) => {
    setTheme(t);
    applyTheme(t);
  };

  const joined = user?.created_at
    ? new Date(user.created_at).toLocaleDateString("id-ID", { day: "numeric", month: "long", year: "numeric" })
    : null;

  return (
    <div className="h-full overflow-y-auto scroll-smooth">
      <div className="mx-auto flex max-w-[1120px] flex-col gap-[22px] px-4 py-6 sm:px-8 sm:py-7">
        <div className="flex flex-col gap-1">
          <h1 className="text-[24px] font-extrabold tracking-tight sm:text-[28px]">Pengaturan</h1>
          <span className="text-sm text-muted-foreground">Profil, keamanan, tampilan, dan sesi login.</span>
        </div>

        <div className="flex flex-wrap items-start gap-5">
          <nav aria-label="Bagian pengaturan" className="sticky top-0 hidden w-[220px] shrink-0 flex-col gap-1 lg:flex">
            {SECTIONS.map((s) => (
              <a
                key={s.id}
                href={`#${s.id}`}
                className="flex h-11 items-center gap-2.5 rounded-xl px-3.5 text-sm font-semibold text-[#334155] hover:bg-card dark:text-foreground"
              >
                <s.icon className="size-[18px] text-primary" />
                {s.label}
              </a>
            ))}
          </nav>

          <div className="flex min-w-0 max-w-[820px] flex-[999_1_480px] flex-col gap-[18px]">
            <section id="profil" className="scroll-mt-4 overflow-hidden rounded-[22px] border bg-card">
              <div className="flex flex-wrap items-center gap-[18px] bg-navy p-6 text-white">
                <span className="flex size-[68px] items-center justify-center rounded-full bg-gold text-2xl font-extrabold text-[#0F1B2D]">
                  {initials(user?.full_name)}
                </span>
                <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                  <strong className="truncate text-xl">{user?.full_name}</strong>
                  <span className="flex flex-wrap items-center gap-2 text-[13px] text-navy-muted">
                    <span className="rounded-full bg-gold/[0.18] px-[9px] py-[3px] font-bold text-gold">{roleLabel(user?.role)}</span>
                    <span className="break-all">{user?.email}</span>
                    {joined && <span>· bergabung {joined}</span>}
                  </span>
                </div>
              </div>
              <form onSubmit={saveProfile} className="grid grid-cols-1 gap-4 p-6 sm:grid-cols-2">
                <div className="flex flex-col gap-1.5">
                  <label htmlFor="set-name" className="text-sm font-semibold">
                    Nama lengkap
                  </label>
                  <Input id="set-name" value={fullName} onChange={(e) => setFullName(e.target.value)} maxLength={100} required />
                </div>
                <div className="flex flex-col gap-1.5">
                  <label htmlFor="set-kpp" className="text-sm font-semibold">
                    Kantor pajak <span className="font-medium text-muted-foreground">(opsional)</span>
                  </label>
                  <Input
                    id="set-kpp"
                    value={kantorPajak}
                    onChange={(e) => setKantorPajak(e.target.value)}
                    placeholder="KPP Pratama Jakarta Selatan"
                    maxLength={200}
                  />
                </div>
                <div className="flex items-center justify-end gap-3 sm:col-span-2">
                  {profileSaved && (
                    <span className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-credit" role="status">
                      <Check className="size-4" />
                      Tersimpan
                    </span>
                  )}
                  <Button type="submit" disabled={!profileDirty || profileSaving || !fullName.trim()}>
                    {profileSaving ? "Menyimpan..." : "Simpan profil"}
                  </Button>
                </div>
              </form>
            </section>

            <section id="keamanan" className="scroll-mt-4 rounded-[22px] border bg-card p-6">
              <form onSubmit={changePassword} className="flex flex-col gap-4">
                <div className="flex flex-col gap-1">
                  <h2 className="text-lg font-extrabold">Ubah password</h2>
                  <span className="text-sm text-muted-foreground">Minimal 8 karakter, campuran huruf dan angka.</span>
                </div>
                {passwordError && (
                  <p role="alert" className="rounded-xl bg-debit-soft px-3.5 py-2.5 text-sm font-semibold text-debit">
                    {passwordError}
                  </p>
                )}
                <div className="grid grid-cols-1 gap-3.5 md:grid-cols-3">
                  <div className="flex flex-col gap-1.5">
                    <label htmlFor="pw-old" className="text-sm font-semibold">
                      Password saat ini
                    </label>
                    <Input
                      id="pw-old"
                      type="password"
                      autoComplete="current-password"
                      value={currentPassword}
                      onChange={(e) => setCurrentPassword(e.target.value)}
                    />
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <label htmlFor="pw-new" className="text-sm font-semibold">
                      Password baru
                    </label>
                    <Input
                      id="pw-new"
                      type="password"
                      autoComplete="new-password"
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      aria-invalid={pwTooShort || undefined}
                      aria-describedby="pw-new-help"
                    />
                    {newPassword && (
                      <>
                        <span className="flex gap-1" aria-hidden="true">
                          {[0, 1, 2, 3].map((i) => (
                            <span
                              key={i}
                              className={cn(
                                "h-[5px] flex-1 rounded-full",
                                i < pw.score ? (pw.score >= 3 ? "bg-[#0B7A43]" : pw.score === 2 ? "bg-gold" : "bg-destructive") : "bg-border"
                              )}
                            />
                          ))}
                        </span>
                        <span
                          id="pw-new-help"
                          className={cn("text-xs font-bold", pw.score >= 3 ? "text-credit" : pw.score === 2 ? "text-warn" : "text-debit")}
                        >
                          {pwTooShort ? "Minimal 8 karakter." : pw.label}
                        </span>
                      </>
                    )}
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <label htmlFor="pw-conf" className="text-sm font-semibold">
                      Ulangi password baru
                    </label>
                    <Input
                      id="pw-conf"
                      type="password"
                      autoComplete="new-password"
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      aria-invalid={pwMismatch || undefined}
                    />
                    {pwMismatch && <span className="text-xs font-semibold text-debit">Belum sama dengan password baru.</span>}
                  </div>
                </div>
                <div className="flex justify-end">
                  <Button type="submit" variant="outline" disabled={!canChangePw}>
                    {passwordSaving ? "Mengubah..." : "Ubah password"}
                  </Button>
                </div>
              </form>
            </section>

            <section id="tampilan" className="flex scroll-mt-4 flex-col gap-3.5 rounded-[22px] border bg-card p-6">
              <h2 className="text-lg font-extrabold">Tampilan</h2>
              <div role="radiogroup" aria-label="Tema" className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                {(
                  [
                    ["light", "Terang"],
                    ["dark", "Gelap"],
                    ["system", "Ikuti sistem"],
                  ] as [ThemeChoice, string][]
                ).map(([value, label]) => (
                  <label
                    key={value}
                    className={cn(
                      "flex cursor-pointer flex-col gap-2.5 rounded-2xl p-3",
                      theme === value ? "border-2 border-primary bg-secondary/50" : "border-[1.5px]"
                    )}
                  >
                    {value === "light" ? (
                      <span className="flex h-16 gap-1.5 rounded-[10px] border border-[#E2E8F0] bg-[#F4F6FA] p-2">
                        <span className="w-[22%] rounded-[5px] bg-[#0B2545]" />
                        <span className="flex-1 rounded-[5px] bg-white" />
                      </span>
                    ) : value === "dark" ? (
                      <span className="flex h-16 gap-1.5 rounded-[10px] bg-[#0A1626] p-2">
                        <span className="w-[22%] rounded-[5px] bg-[#13315C]" />
                        <span className="flex-1 rounded-[5px] bg-[#16233A]" />
                      </span>
                    ) : (
                      <span className="flex h-16 overflow-hidden rounded-[10px] border border-[#E2E8F0]">
                        <span className="flex-1 bg-[#F4F6FA]" />
                        <span className="flex-1 bg-[#0A1626]" />
                      </span>
                    )}
                    <span className="flex items-center gap-2 text-sm font-bold">
                      <input
                        type="radio"
                        name="theme"
                        value={value}
                        checked={theme === value}
                        onChange={() => pickTheme(value)}
                        className="accent-primary"
                      />
                      {value === "system" && <Monitor className="size-4 text-muted-foreground" />}
                      {label}
                    </span>
                  </label>
                ))}
              </div>
            </section>

            <section id="sesi" className="flex scroll-mt-4 flex-wrap items-center gap-4 rounded-[22px] border bg-card p-6">
              <div className="flex min-w-[240px] flex-1 flex-col gap-1">
                <h2 className="text-lg font-extrabold">Keluar</h2>
                <span className="text-sm text-muted-foreground">
                  Keluar dari perangkat ini. Scan yang sedang berjalan tetap diproses di server.
                </span>
              </div>
              <Button variant="destructive" onClick={() => setLogoutOpen(true)}>
                <LogOut />
                Keluar
              </Button>
            </section>
          </div>
        </div>
      </div>
      <LogoutDialog open={logoutOpen} onOpenChange={setLogoutOpen} />
    </div>
  );
}
