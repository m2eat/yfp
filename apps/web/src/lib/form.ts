import type { CSSProperties } from "react";

export const modalBodyStyle: CSSProperties = {
  maxHeight: "calc(100svh - 176px)",
  overflowY: "auto",
  paddingBlockEnd: "var(--yfp-modal-body-padding)",
};

export function focusFirstInvalidField(_errors: unknown, _values: unknown, event?: { target: EventTarget | null }): void {
  const target = event?.target;
  const form = target instanceof HTMLFormElement ? target : target instanceof Element ? target.closest("form") : null;
  if (!form) return;
  requestAnimationFrame(() => {
    const field = Array.from(form.querySelectorAll<HTMLElement>('[aria-invalid="true"]')).find(element => element.getClientRects().length > 0);
    field?.focus();
  });
}
