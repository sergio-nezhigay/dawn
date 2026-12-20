/*
 * <product-description-toggle>
 * Shared "show more / show less" disclosure for the product description (mobile
 * inline block, desktop inline block in the buy column, desktop wide card in
 * sections/main-product.liquid) and the collection description
 * (sections/collection-description.liquid).
 *
 * Two separate states:
 * - "fits": the whole text shows without a clamp, so no button. Measured on
 *   connect, again whenever the text or its width changes (ResizeObserver, fonts,
 *   window load), until the reader first clicks. The button stays unpainted
 *   (CSS gate on [data-measured]) until the first measurement, so short texts
 *   never flash it.
 * - "open": the reader's own choice, set only by clicking.
 *
 * Motion (same speed as the fold-outs: --ui-dur, CSS `ease`; reduced motion is
 * instant). Only the part the reader can see moves, so long texts cost the same
 * as short ones:
 * - Open: the block unrolls from the clamp down to the window's bottom edge, the
 *   fade riding the edge; the rest, off screen, is released 350 ms later.
 * - Close: the page stays tall while the button glides from where the reader
 *   clicked to its place under the heading and the text slides into view; the
 *   part that was off screen is cut before the motion starts.
 * Height and scroll run in one rAF loop so they never drift apart (a smooth
 * scroll would be cancelled by the shrinking page). The clamp's fade mask stays
 * on while the block moves: it keeps the text on its own layer, so the page
 * around it is not repainted every frame (desktop stutter otherwise).
 *
 * The read-more / read-less labels come from data-label-more / data-label-less
 * on the button (written into its <span>) so no locale strings live in this file.
 */
// Show the button only if expanding would reveal at least this much more,
// relative to the clamped height (scales with whichever clamp is in effect).
const REVEAL_THRESHOLD = 0.5;

// CSS `ease` = cubic-bezier(0.25, 0.1, 0.25, 1), solved for y(x).
const bezier = (x1, y1, x2, y2) => (x) => {
  const at = (t, a, b) => 3 * a * t * (1 - t) ** 2 + 3 * b * t * t * (1 - t) + t ** 3;
  let t = x;
  for (let i = 0; i < 8; i++) {
    const err = at(t, x1, x2) - x;
    const slope = 3 * x1 * (1 - t) ** 2 + 6 * (x2 - x1) * t * (1 - t) + 3 * (1 - x2) * t * t;
    if (Math.abs(err) < 1e-4 || !slope) break;
    t -= err / slope;
  }
  return at(Math.min(1, Math.max(0, t)), y1, y2);
};
const ease = bezier(0.25, 0.1, 0.25, 1);

const tween = (ms, step) =>
  new Promise((done) => {
    const start = performance.now();
    const frame = (now) => {
      const p = Math.min(1, (now - start) / ms);
      step(ease(p));
      if (p < 1) requestAnimationFrame(frame);
      else done();
    };
    requestAnimationFrame(frame);
  });

class ProductDescriptionToggle extends HTMLElement {
  constructor() {
    super();
    this.onClick = () => this.toggle();
    this.scheduleFitCheck = () => {
      if (this.userToggled || !this.isConnected) return;
      cancelAnimationFrame(this.fitFrame);
      this.fitFrame = requestAnimationFrame(() => this.fitCheck());
    };
  }

  connectedCallback() {
    if (!this.content) this.setup();
    if (!this.content || !this.button) return;
    this.button.addEventListener('click', this.onClick);
    if (this.userToggled) return;
    this.fitCheck();
    this.resizeObserver = new ResizeObserver(this.scheduleFitCheck);
    for (const el of [this.content, ...this.content.children]) this.resizeObserver.observe(el);
    if (document.fonts) document.fonts.ready.then(this.scheduleFitCheck);
    if (document.readyState !== 'complete') window.addEventListener('load', this.scheduleFitCheck, { once: true });
  }

  setup() {
    this.content =
      this.querySelector('.product__description-content') ||
      this.querySelector('.product__wide-description-body') ||
      this.querySelector('.js-collapse-content');
    this.button = this.querySelector('.product__description-toggle') || this.querySelector('.js-collapse-toggle');
    if (!this.content || !this.button) return;
    this.content.classList.add('is-collapsible');
    this.label = this.button.querySelector('span') || this.button;
    this.labelMore = this.button.dataset.labelMore || this.label.textContent.trim();
    this.labelLess = this.button.dataset.labelLess || this.label.textContent.trim();
  }

  disconnectedCallback() {
    if (!this.button) return;
    this.button.removeEventListener('click', this.onClick);
    this.stopWatching();
  }

  stopWatching() {
    if (this.resizeObserver) this.resizeObserver.disconnect();
    this.resizeObserver = null;
    cancelAnimationFrame(this.fitFrame);
    window.removeEventListener('load', this.scheduleFitCheck);
  }

  get scrollAnchor() {
    const prev = this.previousElementSibling;
    if (prev && prev.tagName === 'H2') return prev;
    return this;
  }

  get anchorOffset() {
    const parsed = parseFloat(getComputedStyle(this.scrollAnchor).scrollMarginTop);
    return Number.isFinite(parsed) ? parsed : 160;
  }

  get duration() {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return 0;
    const value = getComputedStyle(this).getPropertyValue('--ui-dur').trim();
    const ms = value.endsWith('ms') ? parseFloat(value) : parseFloat(value) * 1000;
    return Number.isFinite(ms) ? ms : 200;
  }

  fitCheck() {
    if (this.userToggled || !this.content.offsetParent) return;
    const loaded = document.readyState === 'complete';
    const content = this.content;
    const wasFit = content.classList.contains('is-expanded');
    if (wasFit) content.classList.remove('is-expanded');
    const fits = content.scrollHeight <= content.clientHeight * (1 + REVEAL_THRESHOLD);
    if (fits && !loaded && [...content.querySelectorAll('img')].some((img) => !img.complete)) {
      content.classList.toggle('is-expanded', wasFit);
      return;
    }
    content.classList.toggle('is-expanded', fits);
    this.button.hidden = fits;
    this.setState(fits);
    this.dataset.measured = 'true';
  }

  async toggle() {
    if (this.moving) return;
    this.userToggled = true;
    this.stopWatching();
    clearTimeout(this.releaseTimer);
    this.moving = true;
    try {
      if (this.button.getAttribute('aria-expanded') === 'true') await this.collapse();
      else await this.expand();
    } finally {
      this.moving = false;
    }
  }

  setState(expanded) {
    this.button.setAttribute('aria-expanded', String(expanded));
    this.label.textContent = expanded ? this.labelLess : this.labelMore;
  }

  clearMotion() {
    const style = this.content.style;
    style.maxHeight = style.opacity = style.maskSize = style.webkitMaskSize = style.maskRepeat = style.webkitMaskRepeat = '';
  }

  // Unroll only as far as the reader can see. While it moves, the clamp's own
  // fade mask stays on (it keeps the text on its own layer, so the page around
  // it is not repainted every frame); the class flips once the reader is idle.
  async expand() {
    const content = this.content;
    const ms = this.duration;
    const from = (this.clampHeight = content.clientHeight);
    const full = content.scrollHeight; // read while clamped: no extra layout
    const to = Math.min(full, Math.max(from, innerHeight - content.getBoundingClientRect().top));
    this.setState(true);
    if (!ms || to - from < 8) {
      content.classList.add('is-expanded');
      return;
    }
    // When the whole text fits, the fade dissolves by growing the mask past
    // the bottom edge.
    const fade = to >= full - 1 ? parseFloat(getComputedStyle(content).getPropertyValue('--fade')) || 40 : 0;
    content.style.maxHeight = `${from}px`;
    if (fade) content.style.maskRepeat = content.style.webkitMaskRepeat = 'no-repeat';
    await tween(ms, (p) => {
      content.style.maxHeight = `${from + (to - from) * p}px`;
      if (fade) content.style.maskSize = content.style.webkitMaskSize = `100% calc(100% + ${fade * p}px)`;
    });
    this.releaseTimer = setTimeout(() => {
      content.classList.add('is-expanded');
      this.clearMotion();
    }, 350);
  }

  // Bring the heading back under the sticky header if the reader scrolled past
  // it (reduced motion). The heading's document position does not move as the
  // block shrinks, so `top - offset` is the exact scroll delta.
  reorient() {
    const top = this.scrollAnchor.getBoundingClientRect().top;
    if (top < this.anchorOffset) window.scrollBy(0, top - this.anchorOffset);
  }

  async collapse() {
    const content = this.content;
    const ms = this.duration;
    const clamp = this.clampHeight || content.clientHeight;
    const done = () => {
      content.classList.remove('is-expanded');
      this.clearMotion();
    };
    this.setState(false);
    if (!ms) {
      done();
      this.reorient();
      return;
    }

    // Geometry in document coordinates. The heading does not move while the
    // block below it shrinks, so the final scroll is known up front.
    const startY = scrollY;
    const box = content.getBoundingClientRect();
    const headingTop = this.scrollAnchor.getBoundingClientRect().top;
    const endY = headingTop < this.anchorOffset ? startY + headingTop - this.anchorOffset : startY;
    const buttonTop = this.button.getBoundingClientRect().top;
    const buttonGap = buttonTop - box.bottom; // content bottom -> button
    const contentDocTop = box.top + startY;

    // Start: cut the text so the button keeps its spot on screen, at most
    // ~0.6 window above the clamp, with the scroll set to match; a short fade
    // softens the change of view. Then height and scroll move together.
    let fromHeight = Math.min(box.height, clamp + innerHeight * 0.6);
    let fromY = contentDocTop + fromHeight + buttonGap - buttonTop;
    if (fromY < endY) {
      fromY = endY;
      fromHeight = Math.max(clamp, buttonTop - buttonGap + fromY - contentDocTop);
    }
    const viewChanged = Math.abs(fromY - startY) > 2;
    done(); // the clamp's fade comes back now
    content.style.maxHeight = `${fromHeight}px`;
    if (viewChanged) window.scrollTo(0, fromY);
    const scrolls = Math.abs(endY - fromY) > 1;
    await tween(ms, (p) => {
      content.style.maxHeight = `${fromHeight + (clamp - fromHeight) * p}px`;
      if (scrolls) window.scrollTo(0, fromY + (endY - fromY) * p);
      if (viewChanged) content.style.opacity = String(0.55 + 0.45 * p);
    });
    done();
  }
}

customElements.define('product-description-toggle', ProductDescriptionToggle);
