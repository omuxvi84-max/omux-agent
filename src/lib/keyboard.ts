/** Lift the composer only while a field is focused and the keyboard is covering the page. */
export function watchKeyboard() {
  const root = document.documentElement;
  const sync = () => {
    const el = document.activeElement as HTMLElement | null;
    const typing = Boolean(el && (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT' || el.isContentEditable));
    const vv = window.visualViewport;
    const covered = vv ? Math.max(0, window.innerHeight - vv.height - vv.offsetTop) : 0;
    root.style.setProperty('--kb', typing && covered > 60 ? `${Math.round(covered)}px` : '0px');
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
  };
}
