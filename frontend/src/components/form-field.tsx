import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

/**
 * A labelled text input with an optional hint underneath. `content-start` keeps the label
 * and input at the top of the cell, so fields side by side in a grid line up even when
 * only one of them has a hint (and is taller).
 */
export function Field({ id, label, hint, ...props }: { id: string; label: string; hint?: string } & React.ComponentProps<typeof Input>) {
  return (
    <div className="grid content-start gap-2">
      <Label htmlFor={id}>{label}</Label>
      <Input id={id} autoComplete="off" spellCheck={false} {...props} />
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}
