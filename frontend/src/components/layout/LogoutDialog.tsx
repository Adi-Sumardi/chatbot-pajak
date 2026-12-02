"use client";

import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { useAuth } from "@/lib/auth-context";

export function LogoutDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const { logout } = useAuth();
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Keluar dari Docscan?"
      description="Scan yang sedang berjalan tetap diproses. Anda perlu login lagi untuk melihat hasilnya."
      confirmLabel="Ya, keluar"
      onConfirm={() => {
        onOpenChange(false);
        logout();
      }}
    />
  );
}
