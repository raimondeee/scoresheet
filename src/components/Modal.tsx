import { useEffect, useLayoutEffect, useState, type CSSProperties, type ReactNode } from 'react';

type SheetBox = { top: number; left: number; width: number; height: number };

function readSheetBox(): SheetBox | null {
  if (typeof window === 'undefined' || window.innerWidth <= 760) return null;
  const sheet = document.querySelector('.live-page.with-film .live-sheet');
  if (!(sheet instanceof HTMLElement)) return null;
  const rect = sheet.getBoundingClientRect();
  if (rect.width < 80 || rect.height < 80) return null;
  return { top: rect.top, left: rect.left, width: rect.width, height: rect.height };
}

export function Modal({
  title,
  subtitle,
  onClose,
  children,
  wide = false,
  dock = false,
}: {
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: ReactNode;
  wide?: boolean;
  dock?: boolean;
}) {
  const [sheetBox, setSheetBox] = useState<SheetBox | null>(() => (dock ? readSheetBox() : null));

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  useLayoutEffect(() => {
    if (!dock) {
      setSheetBox(null);
      return;
    }
    const place = () => setSheetBox(readSheetBox());
    place();
    const sheet = document.querySelector('.live-page.with-film .live-sheet');
    const observer = new ResizeObserver(place);
    if (sheet) observer.observe(sheet);
    window.addEventListener('resize', place);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', place);
    };
  }, [dock]);

  const docked = Boolean(dock && sheetBox);
  const dockStyle: CSSProperties | undefined = docked && sheetBox
    ? { top: sheetBox.top, left: sheetBox.left, width: sheetBox.width, height: sheetBox.height }
    : undefined;

  return (
    <div className={docked ? 'modal-back dock-sheet' : 'modal-back'} style={dockStyle} onMouseDown={onClose}>
      <div
        className={wide ? 'modal wide' : 'modal'}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="modal-head">
          <div>
            <h2>{title}</h2>
            {subtitle ? <p>{subtitle}</p> : null}
          </div>
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            Close
          </button>
        </header>
        {children}
      </div>
    </div>
  );
}
