import { useStore } from "../store";
import { useTransient } from "../presence";
import { Icon } from "./Icons";

export function Toasts() {
  const { ref, value: toast, closing, className } = useTransient(useStore((state) => state.toast));
  const clear = useStore((state) => state.clearToast);
  if (!toast) return null;
  return (
    <div ref={ref} key={toast.id} inert={closing} className={`toast ${toast.tone} ${className}`} role="status" data-testid="toast">
      <span className="toast-dot" />
      <div>
        {toast.code && <span className="toast-code">{toast.code}</span>}
        <span>{toast.message}</span>
      </div>
      <button type="button" className="icon-button tiny" onClick={clear} aria-label="Dismiss">
        <Icon name="x" size={12} />
      </button>
    </div>
  );
}
