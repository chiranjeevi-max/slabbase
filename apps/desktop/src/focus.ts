import { useEffect, useRef, type RefObject } from "react";

const FOCUSABLE = [
  "a[href]",
  "button:not([disabled])",
  "textarea:not([disabled])",
  "input:not([disabled]):not([type='hidden'])",
  "select:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
].join(",");

// Tab stops only: an element with tabindex="-1" (a listbox option, a menu
// item) is focusable but never reached by Tab, so it cannot anchor the wrap.
function focusables(node: HTMLElement): HTMLElement[] {
  return Array.from(node.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (element) => element.tabIndex >= 0 && element.getClientRects().length > 0,
  );
}

export function useFocusTrap(
  open: boolean,
  ref: RefObject<HTMLElement | null>,
  active = open,
): void {
  const restoreRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return;
    restoreRef.current = document.activeElement as HTMLElement | null;
    return () => {
      restoreRef.current?.focus?.();
      restoreRef.current = null;
    };
  }, [open]);

  useEffect(() => {
    if (!open || !active) return;
    const node = ref.current;
    if (!node) return;

    // Inert releases keyboard focus immediately. Let the last field's ring
    // fade with the sheet, even when focus has already returned to the opener.
    let lastField: HTMLElement | null = null;
    const rememberField = () => {
      lastField?.removeAttribute("data-sheet-focus");
      const field = document.activeElement;
      lastField = field instanceof HTMLElement && node.contains(field)
        && field.matches('.select, .field-input, input[type="checkbox"]:focus-visible')
        ? field : null;
      lastField?.setAttribute("data-sheet-focus", "");
    };
    node.querySelector("[data-sheet-focus]")?.removeAttribute("data-sheet-focus");
    node.addEventListener("focusin", rememberField);
    rememberField();

    const timer = window.requestAnimationFrame(() => {
      if (node.contains(document.activeElement)) return;
      const preferred = node.querySelector<HTMLElement>(
        "[autofocus], [data-autofocus], input:not([type='hidden']), textarea, select",
      );
      (preferred ?? focusables(node)[0] ?? node).focus();
    });

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Tab") return;
      const list = focusables(node);
      if (list.length === 0) {
        event.preventDefault();
        node.focus();
        return;
      }
      const first = list[0];
      const last = list[list.length - 1];
      if (!first || !last) return;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      node.removeEventListener("focusin", rememberField);
      window.cancelAnimationFrame(timer);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open, active, ref]);
}

/**
 * Keyboard model for a toolbar menu button: focus the first item on open,
 * move with the arrow keys, Home, and End, close on Tab, and close on Escape
 * with focus returned to the opener. Escape is handled in the capture phase
 * so the app-level Escape chain never closes the layer underneath as well.
 * Focus follows the pointer, so the arrow keys continue from the hovered row.
 */
export function useMenuKeyboard(
  open: boolean,
  menuRef: RefObject<HTMLElement | null>,
  openerRef: RefObject<HTMLElement | null>,
  close: () => void,
): void {
  const closeRef = useRef(close);
  closeRef.current = close;

  useEffect(() => {
    if (!open) return;
    const items = () =>
      Array.from(
        menuRef.current?.querySelectorAll<HTMLElement>(
          "[role='menuitem']:not(:disabled)",
        ) ?? [],
      );
    const frame = window.requestAnimationFrame(() => items()[0]?.focus());

    const onKeyDown = (event: KeyboardEvent) => {
      const menu = menuRef.current;
      const owned =
        Boolean(menu?.contains(document.activeElement)) ||
        document.activeElement === openerRef.current;
      if (event.key === "Escape") {
        // A dialog opened over the menu (the palette) owns this Escape.
        if (!owned) return;
        event.preventDefault();
        event.stopPropagation();
        closeRef.current();
        openerRef.current?.focus();
        return;
      }
      if (!menu?.contains(document.activeElement)) return;
      if (event.key === "Tab") {
        closeRef.current();
        return;
      }
      const list = items();
      if (list.length === 0) return;
      const current = list.indexOf(document.activeElement as HTMLElement);
      let next: number;
      if (event.key === "ArrowDown") next = (current + 1) % list.length;
      else if (event.key === "ArrowUp") next = (current - 1 + list.length) % list.length;
      else if (event.key === "Home") next = 0;
      else if (event.key === "End") next = list.length - 1;
      else return;
      event.preventDefault();
      list[next]?.focus();
    };

    const onPointerMove = (event: PointerEvent) => {
      const item = (event.target as Element | null)?.closest<HTMLElement>("[role='menuitem']");
      if (item && menuRef.current?.contains(item) && document.activeElement !== item) {
        item.focus();
      }
    };

    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("pointermove", onPointerMove);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("pointermove", onPointerMove);
    };
  }, [open, menuRef, openerRef]);
}
