export const BANK_LABELS: Record<string, string> = {
  bca: "BCA",
  mandiri: "Mandiri",
  bri: "BRI",
  bni: "BNI",
  cimb: "CIMB Niaga",
  bsi: "BSI",
  danamon: "Danamon",
  permata: "Permata",
  ocbc: "OCBC NISP",
  mega: "Bank Mega",
  other: "Lainnya",
};

const BADGE: Record<string, { short: string; className: string }> = {
  bca: { short: "BCA", className: "bg-[#0B2545] text-white" },
  mandiri: { short: "MDR", className: "bg-[#FFD24D] text-[#0F1B2D]" },
  bri: { short: "BRI", className: "bg-[#E0EAFF] text-[#13315C]" },
  bni: { short: "BNI", className: "bg-[#FFE3CC] text-[#8A3B00]" },
  cimb: { short: "CIMB", className: "bg-[#FDE2E1] text-[#8A1C14]" },
  bsi: { short: "BSI", className: "bg-[#D9F3EE] text-[#075E54]" },
  danamon: { short: "DNM", className: "bg-[#FFF1C2] text-[#7A5200]" },
  permata: { short: "PMT", className: "bg-[#E6F4D9] text-[#2E5E0E]" },
  ocbc: { short: "OCBC", className: "bg-[#FDE2E1] text-[#8A1C14]" },
  mega: { short: "MEGA", className: "bg-[#F1E8FF] text-[#5B21B6]" },
};

export function bankBadge(bank: string | null | undefined) {
  return BADGE[bank || ""] ?? { short: "PDF", className: "bg-muted text-muted-foreground" };
}

export function bankLabel(bank: string | null | undefined) {
  return BANK_LABELS[bank || "other"] ?? "Lainnya";
}
