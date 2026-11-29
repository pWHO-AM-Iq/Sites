import { useEffect, useId, useRef, type ReactNode } from 'react';
import { useProfile } from '../../stores/profile';
import { dialogText } from './text';
import './dialogs.css';

export function useDialogText() {
  const language = useProfile((state) => state.settings.language);
  return dialogText[language];
}

export function Dialog({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const reference = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const text = useDialogText();
  const theme = useProfile((state) => state.settings.theme);
  useEffect(() => {
    const dialog = reference.current;
    if (!dialog) return;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  return (
    <dialog
      className="tt-dialog"
      data-dialog-theme={theme}
      ref={reference}
      aria-labelledby={heading}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <header className="tt-dialog-header">
        <h2 id={heading}>{title}</h2>
        <button type="button" className="tt-dialog-icon" aria-label={text.close} onClick={onClose}>
          ×
        </button>
      </header>
      {children}
    </dialog>
  );
}
