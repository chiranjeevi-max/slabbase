import { useLayoutEffect, useRef, useState, type RefObject } from "react";

// Wait for the actual CSS exit, including Reduce Motion. A second open owns
// the surface immediately, even when its previous animation is still running.
export function usePresence(open: boolean, target?: RefObject<HTMLElement | null>) {
  const ref = useRef<HTMLDivElement>(null);
  const [mounted, setMounted] = useState(open);
  const closing = mounted && !open;
  useLayoutEffect(() => {
    if (open) {
      setMounted(true);
      return;
    }
    if (!mounted) return;
    const node = (target ?? ref).current;
    const exit = node?.getAnimations().find(animation => animation instanceof CSSAnimation);
    if (!exit) {
      setMounted(false);
      return;
    }
    let active = true;
    const finish = () => { if (active) setMounted(false); };
    // A change of motion preference or a hidden parent cancels CSS animations.
    void exit.finished.then(finish, finish);
    return () => { active = false; };
  }, [open, mounted, target]);

  return { ref, mounted, closing, className: closing ? "is-closing" : "" };
}

// A disappearing toast or guide keeps its last content until the fade ends.
export function useTransient<T>(value: T | null) {
  const last = useRef(value);
  const presence = usePresence(value !== null);
  useLayoutEffect(() => {
    if (value !== null || !presence.mounted) last.current = value;
  }, [value, presence.mounted]);
  return { ...presence, value: value ?? (presence.closing ? last.current : null) };
}
