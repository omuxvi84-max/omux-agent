/** Keep the composer flush with the keyboard — never a second lift. */
export function watchKeyboard() {
  const root = document.documentElement;
  const sync = () => {
    const el = document.activeElement as HTMLElement | null;
    const typing = Boolean(el && (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT' || el.isContentEditable));
    const vv = window.visualViewport;
    // Only the overlap that is still covering the layout. When the window
    // already shrank (Android adjustResize / resizes-content) this is ~0.
    const covered = typing && vv
      ? Math.max(0, window.innerHeight - vv.height - vv.offsetTop)
      : 0;
    root.style.setProperty('--kb', covered > 24 ? `${Math.round(covered)}px` : '0px');
    root.classList.toggle('kb', typing);
  };
  const vv = window.visualViewport;
  vv?.addEventListener('resize', sync);
  vv?.addEventListener('scroll', sync);
  window.addEventListener('resize', sync);
  document.addEventListener('focusin', sync);
  document.addEventListener('focusout', () => requestAnimationFrame(sync));
  sync();
  return () => {
    vv?.removeEventListener('resize', sync);
    vv?.removeEventListener('scroll', sync);
    window.removeEventListener('resize', sync);
    document.removeEventListener('focusin', sync);
    root.style.setProperty('--kb', '0px');
    root.classList.remove('kb');
  };
}
