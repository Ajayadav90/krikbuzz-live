import { useEffect, useId, useRef } from 'react';

// The signed-in account details are already available in AuthContext.
// No extra verification request or external email provider is needed.
export default function AccountModal({ isOpen, user, onClose }) {
  const dialog = useRef(null);
  const titleId = useId();

  useEffect(() => {
    if (isOpen && !dialog.current?.open) dialog.current?.showModal();
    else if (!isOpen && dialog.current?.open) dialog.current.close();
  }, [isOpen]);

  return (
    <dialog ref={dialog} aria-labelledby={titleId} onCancel={e => { e.preventDefault(); onClose?.(); }}
      onClick={e => { if (e.target === dialog.current) onClose?.(); }}
      className="m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-md overflow-y-auto rounded-2xl border border-kb-line bg-white p-0 text-slate-900 shadow-2xl backdrop:bg-black/70">
      <div className="p-5 sm:p-6">
        <div className="flex items-center justify-between gap-3">
          <h2 id={titleId} className="text-xl font-bold">My account</h2>
          <button type="button" onClick={onClose} aria-label="Close account" className="min-h-10 rounded-lg border border-kb-line bg-kb-soft px-3 text-sm font-semibold text-slate-700">Close</button>
        </div>
        <div className="mt-4 rounded-xl border border-kb-line bg-kb-soft p-4">
          <div className="flex min-w-0 items-center gap-3">
            <div aria-hidden="true" className="flex size-11 shrink-0 items-center justify-center rounded-full bg-emerald-700 text-lg font-bold text-white">{(user?.name ?? '?').slice(0,1).toUpperCase()}</div>
            <div className="min-w-0">
              <p className="break-words font-semibold text-slate-900">{user?.name}</p>
              <p className="break-all text-sm text-slate-600">{user?.email}</p>
            </div>
          </div>
        </div>
      </div>
    </dialog>
  );
}
