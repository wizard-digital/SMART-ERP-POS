import type { ReactNode } from 'react';

/** Shows a form read-only when the user may view but not change it. */
export function EditScope({ editable, className = '', children }: { editable: boolean; className?: string; children: ReactNode }) {
  return (
    <fieldset disabled={!editable} className={`min-w-0 ${className}`} data-edit-scope={editable ? 'edit' : 'read'}>
      {!editable && (
        <p className="mb-4 rounded border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-600">
          You have view-only access to these settings.
        </p>
      )}
      {children}
    </fieldset>
  );
}
