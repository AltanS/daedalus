import { useEffect, useRef, useState } from 'react';
import { useFetcher } from 'react-router';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '#app/components/ui/alert-dialog';
import { Button } from '#app/components/ui/button';
import { Loader2 } from 'lucide-react';

interface ConfirmActionProps {
  /** The trigger element (usually a button) */
  trigger: React.ReactNode;
  /** Title shown in the confirmation dialog */
  title: string;
  /** Description shown in the confirmation dialog */
  description: string;
  /** Hidden form fields to submit */
  formData?: Record<string, string | number>;
  /** Text for the confirm button (defaults to "Continue") */
  confirmText?: string;
  /** Text for the cancel button (defaults to "Cancel") */
  cancelText?: string;
  /** Variant for the confirm button */
  confirmVariant?: 'default' | 'destructive' | 'outline' | 'secondary' | 'ghost' | 'link';
  /** Callback when action completes successfully */
  onSuccess?: () => void;
  /** Callback when action fails */
  onError?: (error: string) => void;
}

/** Stable identity for the default — an inline `{}` is a new object every render. */
const EMPTY_FORM_DATA: Record<string, string | number> = {};

export function ConfirmAction({
  trigger,
  title,
  description,
  formData = EMPTY_FORM_DATA,
  confirmText = 'Continue',
  cancelText = 'Cancel',
  confirmVariant = 'default',
  onSuccess,
  onError,
}: ConfirmActionProps) {
  const [open, setOpen] = useState(false);
  const fetcher = useFetcher<{ success?: boolean; ok?: boolean; error?: string }>();
  const isSubmitting = fetcher.state !== 'idle';
  const prevStateRef = useRef(fetcher.state);

  useEffect(() => {
    const wasBusy = prevStateRef.current !== 'idle';
    prevStateRef.current = fetcher.state;
    if (!wasBusy || fetcher.state !== 'idle' || !fetcher.data) return;

    if (fetcher.data.success || fetcher.data.ok) {
      // oxlint-disable-next-line react/set-state-in-effect -- close confirmation dialog after fetcher completes
      setOpen(false);
      onSuccess?.();
    } else if (fetcher.data.error) {
      onError?.(fetcher.data.error);
    }
  }, [fetcher.state, fetcher.data, onSuccess, onError]);

  const handleConfirm = () => {
    const form = new FormData();
    Object.entries(formData).forEach(([key, value]) => {
      form.append(key, String(value));
    });
    fetcher.submit(form, { method: 'post' });
  };

  return (
    <AlertDialog open={open} onOpenChange={setOpen}>
      <AlertDialogTrigger asChild>{trigger}</AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        {fetcher.data?.error && (
          <div className="text-sm text-red-600 bg-red-50 dark:bg-red-950 dark:text-red-300 p-3 rounded-lg">
            {fetcher.data.error}
          </div>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={isSubmitting}>{cancelText}</AlertDialogCancel>
          <Button variant={confirmVariant} onClick={handleConfirm} disabled={isSubmitting}>
            {isSubmitting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {confirmText}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
