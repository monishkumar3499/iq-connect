import { Trash2 } from "lucide-react";
import { useState, type ReactNode } from "react";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";

/**
 * "Are you sure?" as a pop-up (shadcn AlertDialog) before anything is deleted. The pop-up
 * stays open, with its buttons disabled, until the delete has finished; the caller shows
 * any error as usual. Escape, the overlay and "Keep it" all cancel.
 */
export function ConfirmDelete({
  open,
  onOpenChange,
  title,
  children,
  confirmLabel = "Yes, delete",
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  children: ReactNode;
  confirmLabel?: string;
  onConfirm: () => Promise<unknown>;
}) {
  const [busy, setBusy] = useState(false);
  const confirm = async () => {
    setBusy(true);
    try {
      await onConfirm();
    } finally {
      setBusy(false);
      onOpenChange(false);
    }
  };
  return (
    <AlertDialog open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <span className="mb-1 grid size-11 place-items-center rounded-xl bg-blush text-blush-ink [&_svg]:size-5">
            <Trash2 />
          </span>
          <AlertDialogTitle className="text-lg font-extrabold text-ink">{title}</AlertDialogTitle>
          <AlertDialogDescription className="text-sm text-muted-foreground">{children}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Keep it</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={busy}
            onClick={(event) => {
              // Stay open until the delete has finished.
              event.preventDefault();
              void confirm();
            }}
          >
            {busy ? "Deleting…" : confirmLabel}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
