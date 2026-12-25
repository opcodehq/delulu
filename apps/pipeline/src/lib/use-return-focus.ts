import { useRef } from "react";

/**
 * Returns focus to whatever opened a dialog. Radix does this only for a
 * `DialogTrigger`, which a dialog opened from code does not have.
 */
export const useReturnFocus = (open: boolean) => {
  const wasOpen = useRef(false);
  const opener = useRef<Element | null>(null);
  // Read while rendering, before anything inside the dialog takes focus.
  if (open && !wasOpen.current) {
    opener.current = document.activeElement;
  }
  wasOpen.current = open;
  return (event: Event) => {
    event.preventDefault();
    if (opener.current instanceof HTMLElement && opener.current.isConnected) {
      opener.current.focus();
    }
  };
};
