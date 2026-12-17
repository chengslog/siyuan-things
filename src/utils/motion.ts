import { cubicOut, quartOut } from 'svelte/easing';
import type { TransitionConfig } from 'svelte/transition';

// Keep the reveal and the following headings on the same timeline, even in reverse.
function groupTiming(duration: number): KeyframeAnimationOptions {
  return { duration, easing: 'cubic-bezier(0.24, 0.46, 0.24, 1)', fill: 'both' };
}

// Near the end of a scrolled list the browser clamps scrollTop when rows
// disappear. Include that displacement in the same animation as the fold.
export function groupScrollShift(top: number, height: number, viewport: number, removed: number) {
  return Math.max(0, top - Math.max(0, height - removed - viewport));
}

/** Respect OS/browser "Reduce motion" accessibility preference. */
export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export interface GroupSiblingSnapshot {
  el: HTMLElement;
  fromTop: number;
}

// Finish layout reads before the first animate() invalidates styles.
function measureGroupOffsets(siblings: readonly GroupSiblingSnapshot[]) {
  return siblings.filter(({ el }) => typeof el.animate === 'function')
    .map(({ el, fromTop }) => ({ el, dy: fromTop - el.getBoundingClientRect().top }));
}

/**
 * GPU-composited group expand animation (ZERO per-frame height layout):
 * reveals the newly mounted group body via clip-path + translate3d + opacity
 * while gliding sibling groups below in pixel-locked translate3d motion.
 */
export function animateGroupExpand(
  bodyEl: HTMLElement,
  siblings: readonly GroupSiblingSnapshot[],
  options: { viewportTop?: number; viewportBottom: number; duration?: number },
): Animation[] {
  const { viewportTop = 0, viewportBottom } = options;
  if ((options.duration ?? 1) <= 0 || prefersReducedMotion() || typeof bodyEl.animate !== 'function') {
    return [];
  }
  const bodyRect = bodyEl.getBoundingClientRect();
  const bodyH = bodyRect.height;
  if (bodyH < 2) return [];

  const visibleStart = Math.max(viewportTop, bodyRect.top);
  const visibleH = Math.max(24, Math.min(bodyH, Math.max(0, viewportBottom - visibleStart) + 72));
  const duration = options.duration ?? Math.min(300, 210 + Math.round(visibleH * 0.16));
  const endInset = Math.max(0, Math.floor(bodyH - visibleH));
  const offsets = measureGroupOffsets(siblings);

  const animations: Animation[] = [
    bodyEl.animate(
      [
        { offset: 0, opacity: 0.3, transform: 'translate3d(0, -5px, 0)', clipPath: `inset(0px 0px ${Math.ceil(bodyH)}px 0px)` },
        { offset: 0.68, opacity: 1 },
        { offset: 1, opacity: 1, transform: 'translate3d(0, 0, 0)', clipPath: `inset(0px 0px ${endInset}px 0px)` },
      ],
      groupTiming(duration),
    ),
  ];

  for (const { el, dy } of offsets) {
    if (Math.abs(dy) < 0.5) continue;
    const startY = dy;
    const endY = Math.abs(dy) <= visibleH + 12 ? 0 : dy + visibleH;
    animations.push(
      el.animate(
        [
          { transform: `translate3d(0, ${startY.toFixed(2)}px, 0)` },
          { transform: `translate3d(0, ${endY.toFixed(2)}px, 0)` },
        ],
        groupTiming(duration),
      ),
    );
  }
  return animations;
}

/**
 * GPU-composited group collapse animation (ZERO per-frame height layout):
 * bodyEl is taken out of flow (.is-collapsing) capped to visibleHeight while
 * fading + clipping upward, and sibling groups below glide up via translate3d.
 */
export function animateGroupCollapse(
  bodyEl: HTMLElement,
  visibleHeight: number,
  siblings: readonly GroupSiblingSnapshot[],
  options: { duration?: number; scrollShift?: number; leading?: HTMLElement[] } = {},
): Animation[] {
  const { duration = Math.min(265, 190 + Math.round(visibleHeight * 0.14)), scrollShift = 0 } = options;
  if (duration <= 0 || visibleHeight < 2 || prefersReducedMotion() || typeof bodyEl.animate !== 'function') {
    return [];
  }
  const offsets = measureGroupOffsets(siblings);

  const animations: Animation[] = [
    bodyEl.animate(
      [
        { offset: 0, opacity: 1, transform: 'translate3d(0, 0, 0)', clipPath: 'inset(0px 0px 0px 0px)' },
        { offset: 0.35, opacity: 0.92 },
        { offset: 1, opacity: 0, transform: 'translate3d(0, -5px, 0)', clipPath: `inset(0px 0px ${Math.ceil(visibleHeight)}px 0px)` },
      ],
      groupTiming(duration),
    ),
  ];

  for (const el of options.leading ?? []) {
    offsets.push({ el, dy: -scrollShift });
  }
  for (const { el, dy: rawDy } of offsets) {
    const startY = Math.min(rawDy, visibleHeight - scrollShift);
    if (Math.abs(startY) < 0.5) continue;
    animations.push(
      el.animate(
        [
          { transform: `translate3d(0, ${startY.toFixed(2)}px, 0)` },
          { transform: 'translate3d(0, 0, 0)' },
        ],
        groupTiming(duration),
      ),
    );
  }
  return animations;
}

/**
 * GPU-composited Things 3 FLIP animation using translate3d + quartOut deceleration.
 * Avoids 2D translate software fallback so sibling task rows glide at 60/120fps.
 */
export function thingsFlip(
  node: Element,
  { from, to }: { from: DOMRect; to: DOMRect },
  params: { delay?: number; duration?: number; easing?: (t: number) => number } = {},
): { delay?: number; duration: number; easing?: (t: number) => number; css?: (t: number, u: number) => string } {
  const { delay = 0, duration = 220, easing = quartOut } = params;
  if (duration <= 0 || prefersReducedMotion()) {
    return { duration: 0 };
  }
  const dx = from.left - to.left;
  const dy = from.top - to.top;
  if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) {
    return { duration: 0 };
  }
  const style = typeof getComputedStyle === 'function' ? getComputedStyle(node) : null;
  const baseTransform = style && style.transform !== 'none' ? `${style.transform} ` : '';
  return {
    delay,
    duration,
    easing,
    css: (_t, u) =>
      `transform: ${baseTransform}translate3d(${(u * dx).toFixed(2)}px, ${(u * dy).toFixed(2)}px, 0);`,
  };
}

/**
 * Smooth Things-3 style height + opacity (+ subtle slide) transition.
 * Uses quartOut deceleration for brisk launch and soft weighted landing.
 */
export function cardCollapse(
  node: HTMLElement,
  params: { duration?: number; disabled?: boolean; slideY?: number; delay?: number } = {},
): TransitionConfig {
  const { duration = 180, disabled = false, slideY = 0, delay = 0 } = params;
  if (disabled || prefersReducedMotion() || typeof getComputedStyle !== 'function') {
    return { duration: 0 };
  }

  const style = getComputedStyle(node);
  const opacity = parseFloat(style.opacity) || 1;
  const height = parseFloat(style.height) || node.offsetHeight || 0;
  const paddingTop = parseFloat(style.paddingTop) || 0;
  const paddingBottom = parseFloat(style.paddingBottom) || 0;
  const marginTop = parseFloat(style.marginTop) || 0;
  const marginBottom = parseFloat(style.marginBottom) || 0;
  const borderTopWidth = parseFloat(style.borderTopWidth) || 0;
  const borderBottomWidth = parseFloat(style.borderBottomWidth) || 0;

  return {
    delay,
    duration,
    easing: quartOut,
    css: (t, u) => {
      const transform = slideY ? `transform: translate3d(0, ${(u * slideY).toFixed(2)}px, 0);` : '';
      return (
        'overflow: hidden;' +
        `opacity: ${(t * opacity).toFixed(3)};` +
        `height: ${(t * height).toFixed(2)}px;` +
        `padding-top: ${(t * paddingTop).toFixed(2)}px;` +
        `padding-bottom: ${(t * paddingBottom).toFixed(2)}px;` +
        `margin-top: ${(t * marginTop).toFixed(2)}px;` +
        `margin-bottom: ${(t * marginBottom).toFixed(2)}px;` +
        `border-top-width: ${(t * borderTopWidth).toFixed(2)}px;` +
        `border-bottom-width: ${(t * borderBottomWidth).toFixed(2)}px;` +
        transform
      );
    },
  };
}

/**
 * Crisp micro-scale + opacity + translateY pop transition for chips, modals and cards.
 */
export function popScale(
  node: HTMLElement,
  params: { duration?: number; disabled?: boolean; y?: number; start?: number; delay?: number } = {},
): TransitionConfig {
  const { duration = 150, disabled = false, y = -4, start = 0.965, delay = 0 } = params;
  if (disabled || prefersReducedMotion() || typeof getComputedStyle !== 'function') {
    return { duration: 0 };
  }

  const opacity = parseFloat(getComputedStyle(node).opacity) || 1;
  const scaleDiff = 1 - start;

  return {
    delay,
    duration,
    easing: cubicOut,
    css: (t, u) =>
      `opacity: ${(t * opacity).toFixed(3)};` +
      `transform: translate3d(0, ${(u * y).toFixed(2)}px, 0) scale(${(start + t * scaleDiff).toFixed(4)});`,
  };
}
