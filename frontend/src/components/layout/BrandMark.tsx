import { cn } from "@/lib/utils";

/** Simple logomark for small sizes; the detailed mascot is only used large (login). */
export function BrandIcon({ className }: { className?: string }) {
  return (
    <span className={cn("flex size-10 shrink-0 items-center justify-center rounded-xl bg-primary", className)}>
      <svg viewBox="0 0 24 24" aria-hidden="true" className="size-6 fill-none stroke-white" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round">
        <path d="M4 8V6a2 2 0 0 1 2-2h2" />
        <path d="M16 4h2a2 2 0 0 1 2 2v2" />
        <path d="M20 16v2a2 2 0 0 1-2 2h-2" />
        <path d="M8 20H6a2 2 0 0 1-2-2v-2" />
        <path d="M8 12h8" />
        <path d="M8 9h5" />
        <path d="M8 15h6" />
      </svg>
    </span>
  );
}

export function BrandMark({ className, light = true }: { className?: string; light?: boolean }) {
  return (
    <span className={cn("flex items-center gap-3", className)}>
      <BrandIcon />
      <span className="flex flex-col leading-none gap-1">
        <span className={cn("text-[17px] font-extrabold tracking-tight", light ? "text-white" : "text-foreground")}>
          Docscan
        </span>
        <span className="text-[11px] font-bold tracking-[0.14em] text-gold">AI PAJAK</span>
      </span>
    </span>
  );
}
