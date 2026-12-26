/** Fit every screen to the visible viewport so headers stay put and the
 *  composer menu (attach, tools, send) sits on the keyboard — never under it. */
export function watchKeyboard() {
  const root = document.documentElement;
  let timer = 0;
  const sync = () => {
    const el = document.activeElement as HTMLElement | null;
    const typing = Boolean(el && (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT' || el.isContentEditable));
    const vv = window.visualViewport;
    const layout = window.innerHeight;
    const visible = vv?.height ?? layout;
    const offset = vv?.offsetTop ?? 0;
    const covered = Math.max(0, layout - visible - offset);
    const shrink = typing && covered > 40;
    root.style.setProperty('--vvh', `${Math.round(shrink ? visible : layout)}px`);
    root.style.setProperty('--vvo', `${Math.round(shrink ? offset : 0)}px`);
    root.classList.toggle('kb', typing);
    if (typing) window.scrollTo(0, 0);
  };
  const later = () => {
    sync();
    window.clearTimeout(timer);
    timer = window.setTimeout(sync, 280);
  };
  const vv = window.visualViewport;
  vv?.addEventListener('resize', later);
  vv?.addEventListener('scroll', later);
  window.addEventListener('resize', later);
  document.addEventListener('focusin', later);
  document.addEventListener('focusout', () => requestAnimationFrame(later));
  sync();
  return () => {
    window.clearTimeout(timer);
    vv?.removeEventListener('resize', later);
    vv?.removeEventListener('scroll', later);
    window.removeEventListener('resize', later);
    document.removeEventListener('focusin', later);
    root.style.removeProperty('--vvh');
    root.style.removeProperty('--vvo');
    root.classList.remove('kb');
  };
}
