"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Lock, MoreVertical, Pencil, Plus, Search, Trash2, X } from "lucide-react";
import api from "@/lib/api";
import { useAuth } from "@/lib/auth-context";
import { initials, isAdminRole, roleLabel } from "@/lib/roles";
import { cn } from "@/lib/utils";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { errorMessage, useToast } from "@/components/common/Toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

interface UserItem {
  id: string;
  email: string;
  full_name: string;
  role: string;
  kantor_pajak: string | null;
  is_active: boolean;
  created_at: string;
}

interface Stats {
  total_users: number;
  active_users: number;
  total_conversations: number;
  total_scans: number;
}

type RoleFilter = "all" | "admin" | "staff" | "inactive";

const ROLE_CHIP: Record<string, string> = {
  superadmin: "bg-[#FFF4D6] text-[#7A5200] dark:bg-warn-soft dark:text-warn",
  admin: "bg-[#E0EAFF] text-[#1E3A8A] dark:bg-secondary dark:text-secondary-foreground",
  staff: "bg-muted text-[#334155] dark:text-foreground",
};
const AVATAR = ["#1B5BD8", "#0B7A43", "#6127B5", "#9A3412", "#0B2545", "#A1170E"];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function randomPassword() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";
  const arr = new Uint32Array(10);
  crypto.getRandomValues(arr);
  const body = Array.from(arr, (n) => chars[n % chars.length]).join("");
  return `Kp-${body.slice(0, 4)}${Math.floor(arr[0] % 10)}${body.slice(4, 8)}`;
}

interface FormState {
  full_name: string;
  email: string;
  password: string;
  role: string;
  kantor_pajak: string;
}
const EMPTY: FormState = { full_name: "", email: "", password: "", role: "staff", kantor_pajak: "" };

export default function AdminPage() {
  const { user } = useAuth();
  const router = useRouter();
  const toast = useToast();
  const isSuper = user?.role === "superadmin";

  const [users, setUsers] = useState<UserItem[] | null>(null);
  const [stats, setStats] = useState<Stats | null>(null);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<RoleFilter>("all");

  const [panelOpen, setPanelOpen] = useState(false);
  const [editing, setEditing] = useState<UserItem | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY);
  const [touched, setTouched] = useState<Partial<Record<keyof FormState, boolean>>>({});
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const [toggleTarget, setToggleTarget] = useState<UserItem | null>(null);
  const [toggling, setToggling] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<UserItem | null>(null);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    if (user && !isAdminRole(user.role)) router.replace("/beranda");
  }, [user, router]);

  const fetchData = useCallback(async () => {
    try {
      const [u, s] = await Promise.all([api.get<UserItem[]>("/admin/users"), api.get<Stats>("/admin/stats")]);
      setUsers(u.data);
      setStats(s.data);
    } catch (e) {
      setUsers((prev) => prev ?? []);
      toast(errorMessage(e, "Gagal memuat data user."), "error");
    }
  }, [toast]);

  useEffect(() => {
    if (isAdminRole(user?.role)) fetchData();
  }, [user?.role, fetchData]);

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (users ?? []).filter((u) => {
      if (filter === "admin" && !isAdminRole(u.role)) return false;
      if (filter === "staff" && u.role !== "staff") return false;
      if (filter === "inactive" && u.is_active) return false;
      return !q || [u.full_name, u.email, u.kantor_pajak || ""].some((v) => v.toLowerCase().includes(q));
    });
  }, [users, search, filter]);

  // Only a superadmin can manage superadmin accounts (enforced by the API too)
  const canManage = (u: UserItem) => isSuper || u.role !== "superadmin";

  const errors = {
    full_name: !form.full_name.trim() ? "Nama wajib diisi." : null,
    email: !EMAIL_RE.test(form.email.trim()) ? "Format email belum lengkap." : null,
    password:
      !editing && !form.password
        ? "Password awal wajib diisi."
        : form.password && form.password.length < 8
          ? "Minimal 8 karakter."
          : null,
  };
  const formValid = !errors.full_name && !errors.email && !errors.password;

  const openCreate = () => {
    setEditing(null);
    setForm({ ...EMPTY, password: randomPassword() });
    setTouched({});
    setFormError(null);
    setPanelOpen(true);
  };

  const openEdit = (u: UserItem) => {
    setEditing(u);
    setForm({ full_name: u.full_name, email: u.email, password: "", role: u.role, kantor_pajak: u.kantor_pajak || "" });
    setTouched({});
    setFormError(null);
    setPanelOpen(true);
  };

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setTouched({ full_name: true, email: true, password: true });
    if (!formValid) return;
    setSaving(true);
    setFormError(null);
    try {
      const body = {
        full_name: form.full_name.trim(),
        email: form.email.trim(),
        role: form.role,
        kantor_pajak: form.kantor_pajak.trim() || null,
        ...(form.password ? { password: form.password } : {}),
      };
      if (editing) await api.patch(`/admin/users/${editing.id}`, body);
      else await api.post("/admin/users", body);
      toast(editing ? "User diperbarui." : `User ${body.full_name} dibuat. Bagikan password awalnya secara pribadi.`, "success");
      setPanelOpen(false);
      fetchData();
    } catch (err) {
      setFormError(errorMessage(err, "Gagal menyimpan user."));
    } finally {
      setSaving(false);
    }
  };

  const doToggle = async () => {
    if (!toggleTarget) return;
    setToggling(true);
    try {
      await api.patch(`/admin/users/${toggleTarget.id}`, { is_active: !toggleTarget.is_active });
      toast(toggleTarget.is_active ? `${toggleTarget.full_name} dinonaktifkan.` : `${toggleTarget.full_name} diaktifkan.`, "success");
      setToggleTarget(null);
      fetchData();
    } catch (e) {
      toast(errorMessage(e, "Gagal mengubah status user."), "error");
    } finally {
      setToggling(false);
    }
  };

  const doDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await api.delete(`/admin/users/${deleteTarget.id}`);
      toast(`${deleteTarget.full_name} dihapus.`, "success");
      setDeleteTarget(null);
      fetchData();
    } catch (e) {
      toast(errorMessage(e, "Gagal menghapus user."), "error");
    } finally {
      setDeleting(false);
    }
  };

  if (!isAdminRole(user?.role)) return null;

  const statCards = [
    { label: "Total user", value: stats?.total_users, tone: "" },
    { label: "Aktif", value: stats?.active_users, tone: "text-credit" },
    { label: "Percakapan", value: stats?.total_conversations, tone: "" },
    { label: "Scan OCR", value: stats?.total_scans, tone: "" },
  ];

  const roles = [
    { value: "staff", title: "Staff", text: "Chat, Scanner, Dokumen." },
    { value: "admin", title: "Admin", text: "+ kelola user staff." },
    { value: "superadmin", title: "Super Admin", text: isSuper ? "+ kelola admin & super admin." : "Hanya bisa diberikan oleh Super Admin." },
  ];

  return (
    <div className="flex h-full overflow-hidden">
      <main className="min-w-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-[1180px] flex-col gap-5 px-4 py-6 sm:px-8 sm:py-7">
          <header className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex flex-col gap-1">
              <h1 className="text-[24px] font-extrabold tracking-tight sm:text-[28px]">Kelola User</h1>
              <span className="text-sm text-muted-foreground">Akun tim, peran, dan status akses.</span>
            </div>
            <Button onClick={openCreate}>
              <Plus />
              Tambah user
            </Button>
          </header>

          <section className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {statCards.map((s) => (
              <div key={s.label} className="flex flex-col gap-1.5 rounded-[18px] border bg-card p-4">
                <span className="text-[13px] font-semibold text-muted-foreground">{s.label}</span>
                {s.value === undefined ? (
                  <span className="h-8 w-16 animate-pulse rounded bg-muted" />
                ) : (
                  <strong className={cn("text-[28px] tnum", s.tone)}>{s.value}</strong>
                )}
              </div>
            ))}
          </section>

          <section className="overflow-hidden rounded-[22px] border bg-card">
            <div className="flex flex-wrap items-center gap-2.5 border-b px-[18px] py-4">
              <div className="flex h-[42px] min-w-[220px] flex-[1_1_240px] items-center gap-2 rounded-xl border px-3 text-muted-foreground focus-within:border-primary">
                <Search className="size-[18px] shrink-0" />
                <label htmlFor="user-search" className="sr-only">
                  Cari user
                </label>
                <input
                  id="user-search"
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Cari nama, email, kantor…"
                  className="min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
                />
              </div>
              {(
                [
                  ["all", "Semua"],
                  ["admin", "Admin"],
                  ["staff", "Staff"],
                  ["inactive", "Nonaktif"],
                ] as [RoleFilter, string][]
              ).map(([k, label]) => (
                <button
                  key={k}
                  type="button"
                  aria-pressed={filter === k}
                  onClick={() => setFilter(k)}
                  className={cn(
                    "h-[38px] rounded-full px-3.5 text-[13px]",
                    filter === k ? "bg-navy font-bold text-white" : "border bg-card font-semibold text-[#334155] dark:text-foreground"
                  )}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="overflow-x-auto">
              <div className="min-w-[720px]">
                <div className="grid grid-cols-[minmax(0,2fr)_130px_minmax(0,1.3fr)_130px_44px] gap-3.5 bg-surface-2 px-[18px] py-2.5 text-xs font-bold text-muted-foreground">
                  <span>USER</span>
                  <span>PERAN</span>
                  <span>KANTOR</span>
                  <span>STATUS</span>
                  <span />
                </div>
                {users === null ? (
                  [0, 1, 2, 3].map((i) => <div key={i} className="mx-[18px] my-3 h-10 animate-pulse rounded-xl bg-muted" />)
                ) : visible.length === 0 ? (
                  <p className="px-[18px] py-10 text-center text-sm text-muted-foreground">Tidak ada user yang cocok.</p>
                ) : (
                  visible.map((u, i) => {
                    const self = u.id === user?.id;
                    const manageable = canManage(u);
                    return (
                      <div
                        key={u.id}
                        className="grid grid-cols-[minmax(0,2fr)_130px_minmax(0,1.3fr)_130px_44px] items-center gap-3.5 border-t border-border/60 px-[18px] py-3"
                      >
                        <span className="flex min-w-0 items-center gap-3">
                          <span
                            className="flex size-[38px] shrink-0 items-center justify-center rounded-full text-[13px] font-extrabold text-white"
                            style={{ background: AVATAR[i % AVATAR.length] }}
                          >
                            {initials(u.full_name)}
                          </span>
                          <span className="flex min-w-0 flex-col">
                            <strong className="truncate text-sm">
                              {u.full_name}
                              {self && <span className="ml-1.5 text-xs font-semibold text-muted-foreground">(Anda)</span>}
                            </strong>
                            <span className="truncate text-[13px] text-muted-foreground">{u.email}</span>
                          </span>
                        </span>
                        <span className={cn("justify-self-start rounded-full px-2.5 py-1 text-xs font-bold", ROLE_CHIP[u.role] ?? ROLE_CHIP.staff)}>
                          {roleLabel(u.role)}
                        </span>
                        <span className="truncate text-[13px] text-[#334155] dark:text-muted-foreground">{u.kantor_pajak || "–"}</span>
                        <span className="flex items-center gap-2">
                          <button
                            type="button"
                            role="switch"
                            aria-checked={u.is_active}
                            aria-label={`${u.is_active ? "Nonaktifkan" : "Aktifkan"} ${u.full_name}`}
                            disabled={self || !manageable}
                            onClick={() => setToggleTarget(u)}
                            className={cn(
                              "relative h-6 w-10 shrink-0 rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-50",
                              u.is_active ? "bg-[#0B7A43]" : "bg-input"
                            )}
                          >
                            <span
                              className={cn(
                                "absolute top-[3px] size-[18px] rounded-full bg-white shadow transition-[left]",
                                u.is_active ? "left-[19px]" : "left-[3px]"
                              )}
                            />
                          </button>
                          <span className={cn("text-[13px] font-bold", u.is_active ? "text-credit" : "text-muted-foreground")}>
                            {u.is_active ? "Aktif" : "Nonaktif"}
                          </span>
                        </span>
                        {manageable ? (
                          <DropdownMenu>
                            <DropdownMenuTrigger
                              aria-label={`Opsi user ${u.full_name}`}
                              className="flex size-9 items-center justify-center rounded-[10px] text-muted-foreground hover:bg-muted"
                            >
                              <MoreVertical className="size-4" />
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end" className="w-44">
                              <DropdownMenuItem onClick={() => openEdit(u)}>
                                <Pencil />
                                Edit
                              </DropdownMenuItem>
                              {!self && (
                                <DropdownMenuItem variant="destructive" onClick={() => setDeleteTarget(u)}>
                                  <Trash2 />
                                  Hapus…
                                </DropdownMenuItem>
                              )}
                            </DropdownMenuContent>
                          </DropdownMenu>
                        ) : (
                          <span title="Hanya Super Admin yang bisa mengelola akun ini" className="flex size-9 items-center justify-center text-muted-foreground">
                            <Lock className="size-4" />
                          </span>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </section>
        </div>
      </main>

      {panelOpen && (
        <>
          <div className="fixed inset-0 z-40 bg-[#0B2545]/40 xl:hidden" onClick={() => setPanelOpen(false)} aria-hidden="true" />
          <aside
            aria-label={editing ? "Edit user" : "Tambah user"}
            className="fixed inset-y-0 right-0 z-50 flex w-full max-w-[420px] flex-col overflow-y-auto border-l bg-card shadow-2xl xl:static xl:z-auto xl:w-[400px] xl:shadow-none"
          >
            <form onSubmit={save} className="flex flex-1 flex-col gap-4 p-6" noValidate>
              <div className="flex items-center justify-between">
                <h2 className="text-xl font-extrabold">{editing ? "Edit user" : "Tambah user"}</h2>
                <button
                  type="button"
                  aria-label="Tutup"
                  onClick={() => setPanelOpen(false)}
                  className="flex size-9 items-center justify-center rounded-[10px] bg-muted"
                >
                  <X className="size-[18px]" />
                </button>
              </div>
              {formError && (
                <p role="alert" className="rounded-xl bg-debit-soft px-3.5 py-2.5 text-sm font-semibold text-debit">
                  {formError}
                </p>
              )}
              {(
                [
                  ["full_name", "Nama lengkap", "text", "name"],
                  ["email", "Email", "email", "email"],
                ] as [keyof FormState, string, string, string][]
              ).map(([key, label, type, ac]) => {
                const err = touched[key] ? errors[key as keyof typeof errors] : null;
                return (
                  <div key={key} className="flex flex-col gap-1.5">
                    <label htmlFor={`nu-${key}`} className="text-sm font-semibold">
                      {label}
                    </label>
                    <Input
                      id={`nu-${key}`}
                      type={type}
                      autoComplete={ac}
                      value={form[key]}
                      onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))}
                      onBlur={() => setTouched((t) => ({ ...t, [key]: true }))}
                      aria-invalid={!!err || undefined}
                    />
                    {err && <span className="text-xs font-semibold text-debit">{err}</span>}
                  </div>
                );
              })}
              <div className="flex flex-col gap-1.5">
                <label htmlFor="nu-password" className="text-sm font-semibold">
                  {editing ? "Password baru " : "Password awal"}
                  {editing && <span className="font-medium text-muted-foreground">(kosongkan jika tidak diganti)</span>}
                </label>
                <div className="flex gap-2">
                  <Input
                    id="nu-password"
                    type="text"
                    autoComplete="new-password"
                    value={form.password}
                    onChange={(e) => setForm((f) => ({ ...f, password: e.target.value }))}
                    onBlur={() => setTouched((t) => ({ ...t, password: true }))}
                    aria-invalid={!!(touched.password && errors.password) || undefined}
                    className="font-mono"
                  />
                  <Button type="button" variant="soft" onClick={() => setForm((f) => ({ ...f, password: randomPassword() }))}>
                    Buat acak
                  </Button>
                </div>
                {touched.password && errors.password && <span className="text-xs font-semibold text-debit">{errors.password}</span>}
              </div>
              <div className="flex flex-col gap-1.5">
                <label htmlFor="nu-kpp" className="text-sm font-semibold">
                  Kantor pajak <span className="font-medium text-muted-foreground">(opsional)</span>
                </label>
                <Input
                  id="nu-kpp"
                  value={form.kantor_pajak}
                  onChange={(e) => setForm((f) => ({ ...f, kantor_pajak: e.target.value }))}
                  placeholder="KPP Pratama Jakarta Selatan"
                />
              </div>
              <fieldset className="flex flex-col gap-2" disabled={editing?.id === user?.id}>
                <legend className="pb-2 text-sm font-semibold">
                  Peran {editing?.id === user?.id && <span className="font-medium text-muted-foreground">(tidak bisa mengubah peran sendiri)</span>}
                </legend>
                {roles.map((r) => {
                  const locked = r.value === "superadmin" && !isSuper;
                  const on = form.role === r.value;
                  return (
                    <label
                      key={r.value}
                      className={cn(
                        "flex items-start gap-2.5 rounded-[14px] p-3",
                        locked
                          ? "cursor-not-allowed border-[1.5px] border-dashed bg-surface-2 text-muted-foreground"
                          : on
                            ? "cursor-pointer border-2 border-primary bg-secondary/50"
                            : "cursor-pointer border-[1.5px]"
                      )}
                    >
                      <input
                        type="radio"
                        name="role"
                        value={r.value}
                        checked={on}
                        disabled={locked}
                        onChange={() => setForm((f) => ({ ...f, role: r.value }))}
                        className="mt-[3px] accent-primary"
                      />
                      <span className="flex flex-col gap-0.5">
                        <strong className="flex items-center gap-1.5 text-sm">
                          {locked && <Lock className="size-3.5" />}
                          {r.title}
                        </strong>
                        <span className="text-[13px] text-muted-foreground">{r.text}</span>
                      </span>
                    </label>
                  );
                })}
              </fieldset>
              <div className="flex-1" />
              <div className="grid grid-cols-2 gap-2.5">
                <Button type="button" variant="outline" onClick={() => setPanelOpen(false)} disabled={saving}>
                  Batal
                </Button>
                <Button type="submit" disabled={saving}>
                  {saving ? "Menyimpan..." : editing ? "Simpan" : "Buat user"}
                </Button>
              </div>
            </form>
          </aside>
        </>
      )}

      <ConfirmDialog
        open={!!toggleTarget}
        onOpenChange={(o) => !o && setToggleTarget(null)}
        title={toggleTarget?.is_active ? `Nonaktifkan ${toggleTarget?.full_name}?` : `Aktifkan ${toggleTarget?.full_name}?`}
        description={
          toggleTarget?.is_active
            ? "User ini tidak bisa login sampai diaktifkan kembali. Datanya tetap tersimpan."
            : "User ini bisa login kembali dengan password lamanya."
        }
        confirmLabel={toggleTarget?.is_active ? "Nonaktifkan" : "Aktifkan"}
        destructive={!!toggleTarget?.is_active}
        busy={toggling}
        onConfirm={doToggle}
      />
      <ConfirmDialog
        open={!!deleteTarget}
        onOpenChange={(o) => !o && setDeleteTarget(null)}
        title={`Hapus ${deleteTarget?.full_name}?`}
        description="Akun, percakapan, dokumen, dan hasil scan milik user ini akan dihapus permanen. Pilih Nonaktifkan jika hanya ingin memblokir akses."
        confirmLabel="Hapus permanen"
        destructive
        busy={deleting}
        onConfirm={doDelete}
      />
    </div>
  );
}
