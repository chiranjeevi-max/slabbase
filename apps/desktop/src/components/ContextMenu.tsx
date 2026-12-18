import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { usePresence } from "../presence";
import { Icon, type IconName } from "./Icons";

export interface ContextMenuItem {
  label: string;
  icon?: IconName;
  danger?: boolean;
  separatorBefore?: boolean;
  onSelect: () => void;
}

interface ContextMenuProps {
  x: number;
  y: number;
  items: ContextMenuItem[];
  onClose: () => void;
}

const EDGE = 8;

export function ContextMenu({ x, y, items, onClose }: ContextMenuProps) {
  const ref = useRef<HTMLDivElement>(null);
  const restoreRef = useRef<HTMLElement | null>(null);
  const [open, setOpen] = useState(true);
  const { mounted, closing } = usePresence(open, ref);
  useEffect(() => {
    if (!mounted) onClose();
  }, [mounted, onClose]);
  const [position, setPosition] = useState({ left: x, top: y });
  const [positioned, setPositioned] = useState(false);

  const dismiss = () => setOpen(false);

  useLayoutEffect(() => {
    if (!open || !positioned) return;
    restoreRef.current = document.activeElement as HTMLElement | null;
    ref.current?.focus({ preventScroll: true });
    return () => {
      if (ref.current?.contains(document.activeElement) || document.activeElement === document.body) {
        restoreRef.current?.focus?.();
      }
    };
  }, [open, positioned]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (ref.current?.contains(event.target as Node)) return;
      dismiss();
    };
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || !ref.current?.contains(document.activeElement)) return;
      event.preventDefault();
      event.stopPropagation();
      dismiss();
    };
    const onScroll = () => dismiss();
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [open]);

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const rect = element.getBoundingClientRect();
    const left = Math.max(EDGE, Math.min(x, window.innerWidth - rect.width - EDGE));
    const top = Math.max(EDGE, Math.min(y, window.innerHeight - rect.height - EDGE));
    setPosition({ left, top });
    setPositioned(true);
  }, [x, y]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Tab") {
      dismiss();
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const buttons = Array.from(
      ref.current?.querySelectorAll<HTMLButtonElement>("button") ?? [],
    );
    if (buttons.length === 0) return;
    const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const direction = event.key === "ArrowDown" ? 1 : -1;
    const next = event.key === "Home" ? 0 : event.key === "End" || (current < 0 && direction < 0)
      ? buttons.length - 1 : (current + direction + buttons.length) % buttons.length;
    buttons[next]?.focus();
  };

  if (!mounted) return null;
  return (
    <div
      ref={ref}
      inert={closing}
      className={`context-menu ${closing ? "is-closing" : ""}`}
      role="menu"
      aria-label="Row actions"
      data-testid="context-menu"
      tabIndex={-1}
      style={{ left: position.left, top: position.top, visibility: positioned ? "visible" : "hidden" }}
      onKeyDown={onKeyDown}
    >
      {items.map((item) => (
        <div key={item.label}>
          {item.separatorBefore && <div className="menu-separator" />}
          <button
            type="button"
            role="menuitem"
            className={item.danger ? "danger" : ""}
            onClick={() => {
              item.onSelect();
              dismiss();
            }}
          >
            {item.icon && <Icon name={item.icon} size={13} />}
            <span>{item.label}</span>
          </button>
        </div>
      ))}
    </div>
  );
}
