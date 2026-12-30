import { useEffect, useRef } from 'react';

/** True when a key press belongs to the shared date picker and must not trigger a form shortcut. */
export function isDatePickerKeyEvent(e: KeyboardEvent): boolean {
    const el = e.target instanceof Element ? e.target : null;
    if (el?.closest('.date-picker-popover')) return true;
    if (e.key === 'Enter' && el?.closest('[data-date-picker]')) return true;
    return e.key === 'Escape' && document.querySelector('.date-picker-popover') !== null;
}

/**
 * Submits the active modal/form when Enter is pressed (excluding input/textarea focus).
 *
 * @param isOpen    - Whether the modal/dialog is currently open
 * @param canSubmit - Whether the form is valid and the submit action is allowed
 * @param onSubmit  - The submit callback to invoke
 *
 * @example
 * useSubmitOnEnter(isModalOpen, !isLoading && !!formData.name, handleSubmit);
 */
export function useSubmitOnEnter(
    isOpen: boolean,
    canSubmit: boolean,
    onSubmit: () => void
): void {
    // Keep a stable ref to onSubmit so the effect doesn't re-register on every render
    const onSubmitRef = useRef(onSubmit);
    useEffect(() => {
        onSubmitRef.current = onSubmit;
    });

    useEffect(() => {
        if (!isOpen) return;

        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.key !== 'Enter' || e.shiftKey) return;
            if (isDatePickerKeyEvent(e)) return;
            const tag = (e.target as HTMLElement).tagName;
            if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
            if (!canSubmit) return;
            e.preventDefault();
            onSubmitRef.current();
        };

        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [isOpen, canSubmit]);
}
