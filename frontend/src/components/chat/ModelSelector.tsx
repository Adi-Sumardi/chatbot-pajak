"use client";

import { cn } from "@/lib/utils";

/** One source for model names (selector, list, message badge). */
export function modelLabel(model: string | undefined, short = false) {
  if (model === "openai") return short ? "OpenAI" : "OpenAI GPT-4.1";
  return short ? "Claude" : "Claude Sonnet";
}

const MODELS = [
  { value: "claude", dot: "bg-[#D97757]" },
  { value: "openai", dot: "bg-[#0B7A43]" },
];

interface ModelSelectorProps {
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}

export default function ModelSelector({ value, onChange, disabled }: ModelSelectorProps) {
  return (
    <div role="group" aria-label="Model AI" className="flex rounded-xl bg-muted p-1">
      {MODELS.map((m) => {
        const on = value === m.value;
        return (
          <button
            key={m.value}
            type="button"
            aria-pressed={on}
            disabled={disabled}
            onClick={() => onChange(m.value)}
            className={cn(
              "flex h-9 items-center gap-[7px] rounded-[9px] px-3 text-[13px] disabled:opacity-60 sm:px-3.5",
              on ? "bg-card font-bold text-foreground shadow-sm" : "font-semibold text-muted-foreground"
            )}
          >
            <span className={cn("size-2 rounded-full", m.dot)} />
            {modelLabel(m.value, true)}
            <span className="hidden sm:inline">{m.value === "claude" && on ? " Sonnet" : ""}</span>
          </button>
        );
      })}
    </div>
  );
}
