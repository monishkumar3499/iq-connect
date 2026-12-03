import { Field as ShadcnField, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";

/**
 * A labelled text input with an optional hint, built from shadcn's Field primitives. The
 * field is a column that starts at the top of its grid cell, so fields side by side line up
 * even when only one of them has a hint (and is taller).
 */
export function Field({ id, label, hint, ...props }: { id: string; label: string; hint?: string } & React.ComponentProps<typeof Input>) {
  return (
    <ShadcnField className="gap-2">
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Input id={id} autoComplete="off" spellCheck={false} {...props} />
      {hint && <FieldDescription className="text-xs">{hint}</FieldDescription>}
    </ShadcnField>
  );
}
