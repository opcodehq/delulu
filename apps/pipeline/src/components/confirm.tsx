import { Button } from "@delulu/design-system/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@delulu/design-system/components/ui/dialog";
import { useReturnFocus } from "../lib/use-return-focus.ts";
import { Panel } from "./page.tsx";

export const Confirm = ({
  open,
  title,
  description,
  action,
  onConfirm,
  onClose,
}: {
  open: boolean;
  title: string;
  description: string;
  action: string;
  onConfirm: () => void;
  onClose: () => void;
}) => {
  const returnFocus = useReturnFocus(open);
  return (
    <Dialog onOpenChange={(next) => !next && onClose()} open={open}>
      <DialogContent onCloseAutoFocus={returnFocus}>
        <Panel className="p-4">
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{description}</DialogDescription>
          </DialogHeader>
        </Panel>
        <DialogFooter className="px-2 pt-2 pb-1">
          <Button onClick={onClose} variant="outline">
            Cancel
          </Button>
          <Button
            onClick={() => {
              onConfirm();
              onClose();
            }}
            variant="destructive"
          >
            {action}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
