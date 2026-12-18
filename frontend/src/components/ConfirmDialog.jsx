export function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel = 'Confirm',
  onConfirm,
  onCancel,
  danger = false,
}) {
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#0A3323]/45 p-4 backdrop-blur-[1px]">
      <div
        className="w-full max-w-md rounded-2xl border border-[#0A3323]/15 bg-[#FCFBF2] p-6"
        style={{ boxShadow: 'var(--kv-shadow-modal)' }}
      >
        <h3 className="text-base font-semibold text-[#0A3323]">{title}</h3>
        <p className="mt-2 text-sm text-[#3B5748]">{message}</p>
        <div className="mt-5 flex justify-end gap-2.5">
          <button
            type="button"
            onClick={onCancel}
            className="kv-btn-secondary px-3.5 py-1.5 text-sm"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className={`${danger ? 'kv-btn-danger' : 'kv-btn-primary'} px-3.5 py-1.5 text-sm`}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
