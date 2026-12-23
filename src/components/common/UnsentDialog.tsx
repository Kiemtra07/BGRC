import React, { useEffect, useId, useRef } from 'react';
import { formatDateTime } from '../../../shared/date-format';
import type { UnsentItem } from '../../services/sync-status';
import { useConfirm } from './ConfirmDialog';

const stateText: Record<UnsentItem['state'], string> = {
  waiting: 'Chờ gửi',
  failed: 'Web không nhận',
  blocked: 'Đợi việc phía trên',
};

/** Danh sách việc đã làm trên máy mà web chưa nhận, kèm chữ đã gõ để làm lại khi bị từ chối. */
export const UnsentDialog: React.FC<{ items: UnsentItem[]; onDiscard: (id: string) => Promise<void>; onClose: () => void }> = ({ items, onDiscard, onClose }) => {
  const ref = useRef<HTMLDialogElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const { confirm, dialog } = useConfirm();

  useEffect(() => {
    const element = ref.current;
    if (element && !element.open) element.showModal();
    // Ô được chọn sẵn là Đóng, không phải nút Bỏ đầu tiên.
    closeRef.current?.focus();
  }, []);

  const discard = async (item: UnsentItem) => {
    const agreed = await confirm({
      title: 'Bỏ việc chưa gửi?',
      message: `"${item.label}" chưa lên web. Bỏ thì mất, kèm các việc làm sau nó trên cùng hồ sơ. Không lấy lại được.`,
      confirmLabel: 'Bỏ việc này',
      tone: 'danger',
    });
    if (agreed) await onDiscard(item.id);
  };

  return (
    <>
      <dialog
        ref={ref}
        aria-labelledby={titleId}
        onCancel={event => { event.preventDefault(); onClose(); }}
        onClick={event => { if (event.target === ref.current) onClose(); }}
        className="w-[min(36rem,calc(100vw-1.5rem))] rounded-2xl border border-rule bg-white p-0 text-slate-800 shadow-2xl backdrop:bg-slate-900/50"
      >
        <div className="space-y-3 p-5">
          <h2 id={titleId} className="text-base font-bold text-slate-900">Việc chưa đồng bộ lên web</h2>
          <p className="text-sm text-slate-600">Ứng dụng tự gửi khi có mạng. Việc web không nhận thì cần bỏ rồi làm lại.</p>
          {items.length === 0 && <p className="text-sm font-semibold text-slate-700">Đã gửi hết.</p>}
          <ul className="max-h-[50vh] space-y-2 overflow-y-auto">
            {items.map(item => (
              <li key={item.id} className="rounded-xl border border-rule p-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-sm font-bold text-slate-900">{item.label}</p>
                    <p className={`text-xs font-semibold ${item.state === 'waiting' ? 'text-slate-500' : 'text-risk'}`}>{formatDateTime(item.createdAt)} · {stateText[item.state]}</p>
                  </div>
                  {!item.fixed && <button type="button" onClick={() => void discard(item)} className="min-h-9 shrink-0 rounded-lg px-3 text-xs font-bold text-risk hover:bg-risk-surface">Bỏ</button>}
                </div>
                {item.state === 'failed' && item.detail && <p className="mt-1.5 text-xs text-risk">{item.detail}</p>}
                {item.note && <p className="mt-1.5 select-all whitespace-pre-wrap rounded-lg bg-slate-50 px-2.5 py-1.5 text-xs text-slate-700">{item.note}</p>}
              </li>
            ))}
          </ul>
          <div className="flex justify-end">
            <button ref={closeRef} type="button" onClick={onClose} className="min-h-11 rounded-xl px-4 text-sm font-bold text-slate-700 hover:bg-slate-100">Đóng</button>
          </div>
        </div>
      </dialog>
      {dialog}
    </>
  );
};
