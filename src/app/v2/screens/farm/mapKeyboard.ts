// Android Chrome shrinks the layout viewport when the on-screen keyboard opens (the app asks for resizes-content).
// On the map that lifts the bottom navigation and the map controls above the keyboard. While the keyboard is open the
// map screen keeps the height it had before, the navigation is hidden, and the keyboard simply covers the bottom.
// The keyboard counts as open only when a text field has focus AND the viewport really lost height: focus alone also
// happens with a hardware keyboard, and a rotation or a browser bar change also resizes the viewport.
import { useEffect } from 'react';

const TEXT = 'input:not([type=radio]):not([type=checkbox]):not([type=button]):not([type=range]):not([type=file]),textarea,[contenteditable=""],[contenteditable="true"]';
const MIN_LOSS = 120;

export const keyboardLost = (stable: number, now: number, focusedText: boolean) => focusedText && stable - now >= MIN_LOSS;

export function useMapKeyboard() {
  useEffect(() => {
    const root = document.documentElement;
    const vv = window.visualViewport;
    const height = () => Math.round(vv?.height ?? window.innerHeight);
    let stable = Math.max(window.innerHeight, height());
    let width = window.innerWidth;
    let open = false;
    const focusedText = () => !!document.activeElement?.matches?.(TEXT);
    const apply = (next: boolean) => {
      open = next;
      if (next) {
        root.style.setProperty('--kb-stable-h', stable + 'px');
        root.setAttribute('data-map-kb', 'open');
      } else {
        root.removeAttribute('data-map-kb');
        root.style.removeProperty('--kb-stable-h');
      }
    };
    const update = () => {
      // a width change is a rotation (or split screen): the old height means nothing, start over
      if (window.innerWidth !== width) {
        width = window.innerWidth;
        stable = Math.max(window.innerHeight, height());
        if (open) apply(false);
      }
      const lost = keyboardLost(stable, Math.min(window.innerHeight, height()), focusedText());
      if (lost !== open) apply(lost);
      // no keyboard: the current height is the new normal (address bar, rotation settled)
      if (!lost && !focusedText()) stable = Math.max(window.innerHeight, height());
      else if (!lost) stable = Math.max(stable, window.innerHeight, height());
    };
    const soon = () => window.setTimeout(update, 60);
    window.addEventListener('resize', update);
    vv?.addEventListener('resize', update);
    document.addEventListener('focusin', soon);
    document.addEventListener('focusout', soon);
    window.addEventListener('orientationchange', soon);
    update();
    return () => {
      window.removeEventListener('resize', update);
      vv?.removeEventListener('resize', update);
      document.removeEventListener('focusin', soon);
      document.removeEventListener('focusout', soon);
      window.removeEventListener('orientationchange', soon);
      root.removeAttribute('data-map-kb');
      root.style.removeProperty('--kb-stable-h');
    };
  }, []);
}
