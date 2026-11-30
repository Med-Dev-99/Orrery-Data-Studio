/**
 * Small component kit in the shadcn/ui style: Tailwind classes + Radix primitives, no runtime theme objects.
 */
import { forwardRef, type ButtonHTMLAttributes, type HTMLAttributes, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes } from "react";
import * as DropdownMenuPrimitive from "@radix-ui/react-dropdown-menu";
import * as SwitchPrimitive from "@radix-ui/react-switch";
import * as TooltipPrimitive from "@radix-ui/react-tooltip";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { cva, type VariantProps } from "class-variance-authority";
import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";
import { Check, ChevronDown, CircleHelp } from "lucide-react";
import { explain, GLOSSARY } from "../glossary";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

// ------------------------------------------------------------------ Button
export const buttonVariants = cva(
  "inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-[6px] text-[12.5px] font-medium transition-colors focus-ring disabled:pointer-events-none disabled:opacity-45 [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        default: "border border-border-strong/80 bg-surface text-foreground hover:bg-surface-2",
        primary: "bg-primary text-primary-foreground hover:bg-primary-hover",
        accent: "bg-accent text-accent-foreground hover:bg-accent-hover",
        ghost: "text-muted hover:bg-surface-2 hover:text-foreground",
        outline: "border border-border-strong bg-transparent hover:bg-surface-2",
        soft: "bg-accent-soft text-accent hover:brightness-[0.97]",
        danger: "text-bad hover:bg-bad/10",
      },
      size: {
        sm: "h-7 px-2.5 text-[12px]",
        md: "h-8 px-3",
        lg: "h-9 px-4 text-[13px]",
        xl: "h-11 px-5 text-[14px]",
        icon: "size-8",
        "icon-sm": "size-7",
      },
    },
    defaultVariants: { variant: "default", size: "md" },
  },
);

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof buttonVariants> {}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(({ className, variant, size, ...props }, ref) => <button ref={ref} className={cn(buttonVariants({ variant, size }), className)} {...props} />);
Button.displayName = "Button";

// ------------------------------------------------------------------ Badge
export const badgeVariants = cva("inline-flex items-center gap-1 rounded-[4px] border px-1.5 py-px text-[11px] font-medium leading-4 whitespace-nowrap", {
  variants: {
    tone: {
      neutral: "border-border bg-surface-2 text-muted",
      ok: "border-ok/25 bg-ok/10 text-ok",
      warn: "border-warn/25 bg-warn/10 text-warn",
      bad: "border-bad/25 bg-bad/10 text-bad",
      primary: "border-accent/30 bg-accent-soft text-accent",
      critical: "border-bad/40 bg-bad text-white",
    },
  },
  defaultVariants: { tone: "neutral" },
});

export function Badge({ className, tone, ...props }: HTMLAttributes<HTMLSpanElement> & VariantProps<typeof badgeVariants>) {
  return <span className={cn(badgeVariants({ tone }), className)} {...props} />;
}

export const SEVERITY_TONE = { critical: "critical", high: "bad", medium: "warn", low: "neutral", info: "primary" } as const;

// ------------------------------------------------------------------ Card
export function Card({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("rounded-[8px] border border-border bg-surface p-3", className)} {...props} />;
}

export function CardTitle({ className, children, right }: { className?: string; children: ReactNode; right?: ReactNode }) {
  return (
    <div className={cn("mb-2 flex items-center justify-between gap-2", className)}>
      <h4 className="m-0 text-[12px] font-semibold text-foreground">{children}</h4>
      {right}
    </div>
  );
}

export function SectionLabel({ children, className, right }: { children: ReactNode; className?: string; right?: ReactNode }) {
  return (
    <div className={cn("eyebrow mt-5 mb-2 flex items-center justify-between", className)}>
      <span>{children}</span>
      {right}
    </div>
  );
}

// ------------------------------------------------------------------ Inputs
export const inputClass =
  "h-7.5 w-full min-w-0 rounded-[6px] border border-border-strong/80 bg-input px-2 text-[12.5px] text-foreground placeholder:text-subtle transition-colors focus-ring focus:border-ring disabled:opacity-50";

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(({ className, ...props }, ref) => <input ref={ref} className={cn(inputClass, className)} {...props} />);
Input.displayName = "Input";

export const Select = forwardRef<HTMLSelectElement, SelectHTMLAttributes<HTMLSelectElement>>(({ className, children, ...props }, ref) => (
  <div className={cn("relative min-w-0", className)}>
    <select ref={ref} className={cn(inputClass, "appearance-none pr-7")} {...props}>
      {children}
    </select>
    <ChevronDown size={13} className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 text-subtle" />
  </div>
));
Select.displayName = "Select";

// ------------------------------------------------------------------ Switch
export function Switch({ checked, onCheckedChange, className, ...rest }: { checked: boolean; onCheckedChange: (v: boolean) => void; className?: string; "aria-label"?: string }) {
  return (
    <SwitchPrimitive.Root
      checked={checked}
      onCheckedChange={onCheckedChange}
      className={cn("inline-flex h-4.5 w-8 shrink-0 cursor-pointer items-center rounded-full border border-transparent bg-border-strong transition-colors focus-ring data-[state=checked]:bg-primary", className)}
      {...rest}
    >
      <SwitchPrimitive.Thumb className="block size-3.5 translate-x-0.5 rounded-full bg-white shadow transition-transform data-[state=checked]:translate-x-[15px] data-[state=checked]:bg-primary-foreground" />
    </SwitchPrimitive.Root>
  );
}

// ------------------------------------------------------------------ Tooltip
export const TooltipProvider = TooltipPrimitive.Provider;

export function Tip({ content, children, side = "bottom" }: { content: ReactNode; children: ReactNode; side?: "top" | "bottom" | "left" | "right" }) {
  if (!content) return <>{children}</>;
  return (
    <TooltipPrimitive.Root delayDuration={250}>
      <TooltipPrimitive.Trigger asChild>{children}</TooltipPrimitive.Trigger>
      <TooltipPrimitive.Portal>
        <TooltipPrimitive.Content side={side} sideOffset={6} className="z-50 max-w-80 rounded-[6px] border border-border bg-surface px-2.5 py-1.5 text-[12px] leading-snug text-foreground shadow-pop whitespace-pre-line">
          {content}
        </TooltipPrimitive.Content>
      </TooltipPrimitive.Portal>
    </TooltipPrimitive.Root>
  );
}

/** A small "?" next to a term; hovering or focusing it explains the term in plain words. */
export function InfoTip({ term, children, side = "bottom", className }: { term?: string; children?: ReactNode; side?: "top" | "bottom" | "left" | "right"; className?: string }) {
  const text = children ?? (term ? explain(term) : undefined);
  if (!text) return null;
  return (
    <TooltipPrimitive.Root delayDuration={120}>
      <TooltipPrimitive.Trigger asChild>
        <button type="button" className={cn("inline-flex size-3.5 shrink-0 items-center justify-center rounded-full text-subtle transition-colors hover:text-foreground focus-ring", className)} aria-label={term ? `What is ${term}?` : "More information"} onClick={(e) => e.stopPropagation()}>
          <CircleHelp size={12} strokeWidth={2} />
        </button>
      </TooltipPrimitive.Trigger>
      <TooltipPrimitive.Portal>
        <TooltipPrimitive.Content side={side} sideOffset={6} className="z-50 max-w-72 rounded-[6px] border border-border bg-surface px-3 py-2 text-[12px] leading-relaxed text-foreground shadow-pop">
          {term && <div className="eyebrow mb-1 !text-accent">{GLOSSARY[term]?.title ?? term}</div>}
          {text}
        </TooltipPrimitive.Content>
      </TooltipPrimitive.Portal>
    </TooltipPrimitive.Root>
  );
}

// ------------------------------------------------------------------ Dropdown menu
export const DropdownMenu = DropdownMenuPrimitive.Root;
export const DropdownMenuTrigger = DropdownMenuPrimitive.Trigger;

export function DropdownMenuContent({ className, children, align = "start" }: { className?: string; children: ReactNode; align?: "start" | "end" | "center" }) {
  return (
    <DropdownMenuPrimitive.Portal>
      <DropdownMenuPrimitive.Content align={align} sideOffset={6} className={cn("z-50 min-w-56 overflow-hidden rounded-[8px] border border-border bg-surface p-1 shadow-pop", className)}>
        {children}
      </DropdownMenuPrimitive.Content>
    </DropdownMenuPrimitive.Portal>
  );
}

export function DropdownMenuItem({ className, children, onSelect, selected, disabled }: { className?: string; children: ReactNode; onSelect?: () => void; selected?: boolean; disabled?: boolean }) {
  return (
    <DropdownMenuPrimitive.Item disabled={disabled} onSelect={onSelect} className={cn("flex cursor-pointer items-center gap-2 rounded-[5px] px-2 py-1.5 text-[12.5px] outline-none select-none data-[disabled]:pointer-events-none data-[disabled]:opacity-45 data-[highlighted]:bg-surface-2", className)}>
      <span className="flex min-w-0 flex-1 items-center gap-2">{children}</span>
      {selected && <Check size={13} className="text-primary" />}
    </DropdownMenuPrimitive.Item>
  );
}

export function DropdownMenuLabel({ children }: { children: ReactNode }) {
  return <DropdownMenuPrimitive.Label className="eyebrow px-2 pt-2 pb-1">{children}</DropdownMenuPrimitive.Label>;
}

export function DropdownMenuSeparator() {
  return <DropdownMenuPrimitive.Separator className="-mx-1 my-1 h-px bg-border" />;
}

// ------------------------------------------------------------------ Dialog
export function Dialog({ open, onOpenChange, children, className, title }: { open: boolean; onOpenChange: (o: boolean) => void; children: ReactNode; className?: string; title: string }) {
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-[#0c0b09]/45" />
        <DialogPrimitive.Content aria-describedby={undefined} className={cn("fixed top-[14vh] left-1/2 z-50 w-[640px] max-w-[calc(100vw-32px)] -translate-x-1/2 overflow-hidden rounded-[10px] border border-border bg-surface shadow-pop", className)}>
          <DialogPrimitive.Title className="sr-only">{title}</DialogPrimitive.Title>
          {children}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

// ------------------------------------------------------------------ Meter / Kbd / Stat
export function Meter({ value, max = 1, tone, className, height = 4 }: { value: number; max?: number; tone?: "auto" | "primary" | "ok" | "warn" | "bad" | "neutral"; className?: string; height?: number }) {
  const ratio = max > 0 ? value / max : 0;
  const t = tone === undefined || tone === "auto" ? (ratio >= 1 ? "bad" : ratio >= 0.8 ? "warn" : "ok") : tone;
  const color = { primary: "var(--primary)", ok: "var(--ok)", warn: "var(--warn)", bad: "var(--bad)", neutral: "var(--subtle-foreground)" }[t];
  return (
    <div className={cn("w-full overflow-hidden rounded-full bg-surface-3", className)} style={{ height }}>
      <div className="h-full rounded-full transition-[width] duration-300" style={{ width: `${Math.max(1.5, Math.min(100, ratio * 100))}%`, background: color }} />
    </div>
  );
}

export function Kbd({ children, className }: { children: ReactNode; className?: string }) {
  return <kbd className={cn("inline-flex h-4.5 min-w-4.5 items-center justify-center rounded-[4px] border border-border-strong bg-surface-2 px-1 font-mono text-[10px] font-medium text-muted", className)}>{children}</kbd>;
}

export function Stat({ label, value, tone, hint, className }: { label: ReactNode; value: ReactNode; tone?: "ok" | "warn" | "bad"; hint?: ReactNode; className?: string }) {
  return (
    <div className={cn("min-w-0", className)}>
      <div className="truncate text-[11px] text-muted">{label}</div>
      <div className={cn("truncate text-[15px] font-semibold tabular", tone === "ok" && "text-ok", tone === "warn" && "text-warn", tone === "bad" && "text-bad")}>{value}</div>
      {hint && <div className="truncate text-[11px] text-muted">{hint}</div>}
    </div>
  );
}

export function Empty({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("flex min-h-24 flex-col items-center justify-center gap-1.5 rounded-[8px] border border-dashed border-border-strong px-6 py-6 text-center text-[12.5px] leading-relaxed text-muted", className)}>{children}</div>;
}

export function Table({ head, children, className }: { head: ReactNode[]; children: ReactNode; className?: string }) {
  return (
    <div className={cn("overflow-auto", className)}>
      <table className="w-full border-collapse text-[12px]">
        <thead>
          <tr>
            {head.map((h, i) => (
              <th key={i} className="border-b border-border px-2 py-1.5 text-left text-[11px] font-medium whitespace-nowrap text-muted">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="[&_td]:border-b [&_td]:border-border [&_td]:px-2 [&_td]:py-1.5 [&_tr:last-child_td]:border-0">{children}</tbody>
      </table>
    </div>
  );
}
