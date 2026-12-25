import { useCallback, useEffect, useRef, useState } from 'react';

/** Where the sidebar stops being a drawer: Tailwind's `lg` */
const DESKTOP_QUERY = '(min-width: 1024px)';

/**
 * State of a sidebar that is an off-canvas drawer below `lg`. CSS decides what
 * it looks like; this opens and closes it, moves the focus in and back, and
 * keeps the page behind from scrolling. It closes on Escape, on a change of
 * page and when the window grows to desktop size.
 *
 * Make the rest of the page `inert` while `open`, so that focus stays inside.
 */
export function useDrawer<T extends HTMLElement = HTMLElement>(pathname: string) {
  const [open, setOpen] = useState(false);
  const [openedOn, setOpenedOn] = useState(pathname);
  const drawerRef = useRef<T>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  if (openedOn !== pathname) {
    setOpenedOn(pathname);
    setOpen(false);
  }

  const openDrawer = useCallback(() => setOpen(true), []);
  const closeDrawer = useCallback(() => setOpen(false), []);

  useEffect(() => {
    if (!open) return;
    const trigger = triggerRef.current;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    drawerRef.current?.querySelector<HTMLElement>('[data-drawer-focus]')?.focus();

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('keydown', onKeyDown);

    const desktop = window.matchMedia?.(DESKTOP_QUERY);
    const onResize = () => {
      if (desktop?.matches) setOpen(false);
    };
    desktop?.addEventListener?.('change', onResize);

    return () => {
      document.body.style.overflow = overflow;
      document.removeEventListener('keydown', onKeyDown);
      desktop?.removeEventListener?.('change', onResize);
      trigger?.focus();
    };
  }, [open]);

  return { open, openDrawer, closeDrawer, drawerRef, triggerRef };
}

/** Classes that slide a fixed sidebar in and out below `lg` */
export const drawerClasses = (open: boolean): string =>
  open
    ? // No transition on visibility while opening: focus moves in at once
      'visible translate-x-0 transition-[translate,width] lg:visible'
    : 'invisible -translate-x-full transition-[translate,visibility,width] lg:visible lg:translate-x-0';
