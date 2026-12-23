'use client';

import { AlertDialog } from '@base-ui/react/alert-dialog';
import { useState } from 'react';
import { Button } from '@/components/ui/button';

type Request = { title: string; description: string; action: string; onConfirm: () => void };

/** Asks before something that cannot be undone. Render the second value on the page. */
export function useConfirm() {
  const [open, setOpen] = useState(false);
  // Kept after closing, so that the text does not vanish before the dialog does.
  const [request, setRequest] = useState<Request>();
  const confirm = (next: Request) => {
    setRequest(next);
    setOpen(true);
  };

  const dialog = (
    <AlertDialog.Root open={open} onOpenChange={setOpen}>
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className="fixed inset-0 z-50 bg-black/50" />
        <AlertDialog.Popup className="fixed top-1/2 left-1/2 z-50 max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 space-y-2 overflow-y-auto rounded-lg border bg-popover p-6 text-popover-foreground shadow-lg outline-none">
          <AlertDialog.Title className="font-semibold wrap-anywhere">
            {request?.title}
          </AlertDialog.Title>
          <AlertDialog.Description className="text-sm wrap-anywhere text-muted-foreground">
            {request?.description}
          </AlertDialog.Description>
          <div className="flex justify-end gap-2 pt-4">
            <AlertDialog.Close render={<Button variant="outline" />}>Cancel</AlertDialog.Close>
            <AlertDialog.Close
              render={<Button variant="destructive" />}
              onClick={() => request?.onConfirm()}
            >
              {request?.action}
            </AlertDialog.Close>
          </div>
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
  return [confirm, dialog] as const;
}
