// Lightweight image zoom: click a .zoomable image to open modal.
// Zoom via +/− buttons; drag-to-pan with mouse, touch, or trackpad.

const imagePreloadCache = new Set();

export function preloadImageZoomSrc(src) {
  if (!src || imagePreloadCache.has(src)) return;
  imagePreloadCache.add(src);
  const preloadImg = new Image();
  preloadImg.decoding = 'async';
  preloadImg.src = src;
}

const createModal = ({
  srcs = [],
  startIndex = 0,
  previewSrcs = [],
  alts = [],
  captions = [],
  prep = [],
  onCaptionSelect,
  onIndexChange,
  onClose,
} = {}) => {
  const opener = document.activeElement;
  const inertedSiblings = [];

  // Every part is position: fixed, so this wrapper only groups them for assistive tech.
  const dialog = document.createElement('div');
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-label', 'Image viewer');

  // Shared by every control surface; the artwork keeps its own softer radius.
  const CONTROL_RADIUS = '3px';
  const BUTTON_SIZE = 36;
  const TOOLBAR_GAP = 8;

  const modal = document.createElement('div');
  modal.style.cssText = `
    position: fixed;
    top: 0; left: 0; right: 0;
    display: flex; align-items: center; justify-content: center;
    background: rgba(0,0,0,0.85);
    z-index: 9999;
    overflow: hidden;
    touch-action: none;
  `;

  const topFade = document.createElement('div');
  topFade.style.cssText = `
    position: fixed;
    top: 0; left: 0; right: 0;
    height: 38vh;
    pointer-events: none;
    z-index: 10001;
    opacity: 0.22;
    transition: opacity 0.18s cubic-bezier(0.22, 1, 0.36, 1);
    background: linear-gradient(
      to bottom,
      rgba(0, 0, 0, 0.9) 0%,
      rgba(0, 0, 0, 0.58) 28%,
      rgba(0, 0, 0, 0.2) 62%,
      rgba(0, 0, 0, 0) 100%
    );
  `;

  const setModalHeight = () => {
    modal.style.height = window.innerHeight + 'px';
  };
  setModalHeight();
  window.addEventListener('resize', setModalHeight);

  document.body.style.overflow = 'hidden';

  const img = document.createElement('img');
  img.decoding = 'async';
  // The main image is what the user is looking at — make sure it's
  // prioritized over the (already-lightweight) thumbnail strip requests.
  img.fetchPriority = 'high';
  img.style.cssText = `
    max-width: 95vw; max-height: 95vh;
    box-shadow: 0 8px 32px rgba(0,0,0,0.6);
    border-radius: 6px;
    object-fit: contain;
    transform-origin: 0 0;
    user-select: none;
    transition: transform 0.15s ease;
  `;

  // The preview is a 560px-wide asset and the full image is the original, so
  // letting them size themselves made the artwork jump on swap. Both get the
  // same box instead: the aspect ratio fitted to the max-width/max-height the
  // stylesheet already resolved (which varies with the thumbnail-strip layout).
  //
  // Navigating carries the previous image's box for a frame before this runs,
  // which is why the element is object-fit: contain — a stale box letterboxes
  // rather than stretching the artwork. In the steady state it's a no-op.
  const fitImageToBox = () => {
    if (!img.naturalWidth || !img.naturalHeight) return;

    const computed = window.getComputedStyle(img);
    const maxWidth = parseFloat(computed.maxWidth);
    const maxHeight = parseFloat(computed.maxHeight);
    if (!Number.isFinite(maxWidth) || !Number.isFinite(maxHeight)) return;

    const ratio = img.naturalWidth / img.naturalHeight;
    let width = maxWidth;
    let height = width / ratio;
    if (height > maxHeight) {
      height = maxHeight;
      width = height * ratio;
    }

    img.style.width = `${width}px`;
    img.style.height = `${height}px`;
  };

  img.addEventListener('load', fitImageToBox);
  window.addEventListener('resize', fitImageToBox);

  const toolbar = document.createElement('div');
  toolbar.style.cssText = `
    position: fixed; bottom: 16px; right: 16px;
    display: flex; gap: ${TOOLBAR_GAP}px;
    z-index: 10000;
  `;

  // Sits in the artwork's bottom-left corner, which stays clear in every
  // layout: the toolbar moves between bottom-right and top-right, and the
  // thumbnail strip is bottom-center. Placed via positionLoadingIndicator().
  //
  // Dark fill rather than the buttons' light one: those sit on the dark
  // backdrop, but this sits on the artwork, which can be any value — a
  // white-on-cream chip vanished on light pieces.
  const loadingIndicator = document.createElement('div');
  loadingIndicator.setAttribute('role', 'status');
  loadingIndicator.setAttribute('aria-label', 'Loading full-resolution image');
  // opacity alone still exposes it to screen readers, so gate that separately.
  loadingIndicator.setAttribute('aria-hidden', 'true');
  loadingIndicator.style.cssText = `
    position: fixed;
    top: 16px; left: 16px;
    width: 36px; height: 36px;
    display: flex; align-items: center; justify-content: center;
    background: rgba(0,0,0,0.5);
    backdrop-filter: blur(4px);
    border: 1px solid rgba(255,255,255,0.4);
    border-radius: ${CONTROL_RADIUS};
    z-index: 10002;
    opacity: 0;
    pointer-events: none;
    transition: opacity 0.18s ease;
  `;

  const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const spinner = document.createElement('div');
  spinner.style.cssText = `
    width: 20px; height: 20px;
    border: 2px solid rgba(255,255,255,0.4);
    border-radius: 50%;
    ${prefersReducedMotion ? '' : 'border-top-color: #fff;'}
  `;
  loadingIndicator.appendChild(spinner);

  // WAAPI rather than a keyframes rule: this script styles everything inline
  // and has no stylesheet to attach @keyframes to.
  const spinAnimation = prefersReducedMotion
    ? null
    : spinner.animate(
        [{ transform: 'rotate(0deg)' }, { transform: 'rotate(360deg)' }],
        { duration: 700, iterations: Infinity, easing: 'linear' }
      );
  spinAnimation?.pause();

  const LOADING_INDICATOR_SIZE = 36;
  const LOADING_INDICATOR_INSET = 12;
  const LOADING_INDICATOR_VIEWPORT_MARGIN = 16;

  let trackingRaf = null;
  let lastIndicatorLeft = null;
  let lastIndicatorTop = null;

  // Follows the artwork's bottom-left corner, but a zoomed image runs past the
  // screen edges — clamp so the indicator never drifts out of view.
  const positionLoadingIndicator = () => {
    const rect = img.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;

    const maxLeft = window.innerWidth - LOADING_INDICATOR_SIZE - LOADING_INDICATOR_VIEWPORT_MARGIN;
    let maxTop = window.innerHeight - LOADING_INDICATOR_SIZE - LOADING_INDICATOR_VIEWPORT_MARGIN;
    const left = Math.max(
      LOADING_INDICATOR_VIEWPORT_MARGIN,
      Math.min(maxLeft, rect.left + LOADING_INDICATOR_INSET)
    );

    // A deep zoom clamps the indicator to the bottom of the screen, which is
    // where the thumbnail strip lives on narrow viewports — stop above it.
    const stripRect = thumbStrip?.getBoundingClientRect();
    if (stripRect && stripRect.height > 0 && left + LOADING_INDICATOR_SIZE > stripRect.left) {
      maxTop = Math.min(maxTop, stripRect.top - LOADING_INDICATOR_INSET - LOADING_INDICATOR_SIZE);
    }

    const top = Math.max(
      LOADING_INDICATOR_VIEWPORT_MARGIN,
      Math.min(maxTop, rect.bottom - LOADING_INDICATOR_INSET - LOADING_INDICATOR_SIZE)
    );

    if (left === lastIndicatorLeft && top === lastIndicatorTop) return;
    lastIndicatorLeft = left;
    lastIndicatorTop = top;
    loadingIndicator.style.left = `${left}px`;
    loadingIndicator.style.top = `${top}px`;
  };

  // Polled per frame rather than hooked into each mutation: the box moves from
  // zoom transitions, pans, resizes and the preview swap alike, and this only
  // runs while the spinner is actually up.
  const trackLoadingIndicator = () => {
    positionLoadingIndicator();
    trackingRaf = window.requestAnimationFrame(trackLoadingIndicator);
  };

  const stopTrackingLoadingIndicator = () => {
    if (trackingRaf === null) return;
    window.cancelAnimationFrame(trackingRaf);
    trackingRaf = null;
  };

  // Hover preloading means the full image is often already cached, so hold the
  // indicator back briefly rather than flashing it on every instant swap.
  const LOADING_INDICATOR_DELAY_MS = 180;
  let loadingDelayTimer = null;

  const showLoadingIndicator = () => {
    if (loadingDelayTimer !== null) return;
    loadingDelayTimer = window.setTimeout(() => {
      loadingDelayTimer = null;
      positionLoadingIndicator();
      loadingIndicator.style.opacity = '1';
      loadingIndicator.setAttribute('aria-hidden', 'false');
      spinAnimation?.play();
      if (trackingRaf === null) trackLoadingIndicator();
    }, LOADING_INDICATOR_DELAY_MS);
  };

  const hideLoadingIndicator = () => {
    if (loadingDelayTimer !== null) {
      window.clearTimeout(loadingDelayTimer);
      loadingDelayTimer = null;
    }
    stopTrackingLoadingIndicator();
    loadingIndicator.style.opacity = '0';
    loadingIndicator.setAttribute('aria-hidden', 'true');
    spinAnimation?.pause();
  };

  const btnStyle = `
    width: ${BUTTON_SIZE}px; height: ${BUTTON_SIZE}px;
    background: rgba(255,255,255,0.15);
    backdrop-filter: blur(4px);
    border: 1px solid rgba(255,255,255,0.3);
    border-radius: ${CONTROL_RADIUS};
    color: #fff;
    font-size: 20px; line-height: 1;
    cursor: pointer;
    display: flex; align-items: center; justify-content: center;
    touch-action: manipulation;
    -webkit-tap-highlight-color: transparent;
  `;

  const makeBtn = (glyph, name) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = glyph;
    btn.setAttribute('aria-label', name);
    btn.style.cssText = btnStyle;
    btn.addEventListener('mouseenter', () => {
      btn.style.background = 'rgba(255,255,255,0.3)';
    });
    btn.addEventListener('mouseleave', () => {
      btn.style.background = 'rgba(255,255,255,0.15)';
    });
    return btn;
  };

  const btnZoomIn = makeBtn('+', 'Zoom in');
  const btnZoomOut = makeBtn('−', 'Zoom out');
  const btnClose = makeBtn('×', 'Close');
  const isTouchUI = window.matchMedia('(pointer: coarse)').matches;
  // When there's more than one image, a thumbnail strip is pinned to the
  // bottom center; keep the toolbar at the top instead so they never overlap.
  const showThumbStrip = srcs.length > 1;
  if (isTouchUI || showThumbStrip) {
    toolbar.style.top = '16px';
    toolbar.style.right = '16px';
    toolbar.style.bottom = 'auto';
  }
  if (showThumbStrip) {
    // Mobile: portrait images are often width-constrained and never reach
    // max-height, so centering (with a shrunk max-height that guarantees
    // bottom clearance) keeps the leftover space symmetric and avoids an
    // awkward dead gap. Larger screens have room to spare, so anchor the
    // image near the top instead — that reclaims the space a centered
    // layout would otherwise waste above the image, letting it render
    // bigger while still clearing the thumbnail strip below.
    const isLargeViewport = window.matchMedia('(min-width: 768px)').matches;
    if (isLargeViewport) {
      const TOP_MARGIN = 24;
      const BOTTOM_RESERVE = 90;
      modal.style.alignItems = 'flex-start';
      img.style.marginTop = `${TOP_MARGIN}px`;
      img.style.maxHeight = `calc(100vh - ${TOP_MARGIN + BOTTOM_RESERVE}px)`;
    } else {
      img.style.maxHeight = 'calc(95vh - 110px)';
    }
  }
  if (isTouchUI) {
    toolbar.append(btnClose);
  } else {
    toolbar.append(btnZoomIn, btnZoomOut, btnClose);
  }

  // The caption and prep panels sit over the artwork, so the fill is dark enough to keep
  // their light text readable over pale paper.
  const PANEL_STYLE = `
    box-sizing: border-box;
    background: rgba(0,0,0,0.72);
    backdrop-filter: blur(4px);
    border: 1px solid rgba(255,255,255,0.3);
    border-radius: ${CONTROL_RADIUS};
    color: rgba(255,255,255,0.78);
    font-family: var(--font-serif, serif);
    z-index: 10000;
  `;

  // What the image may fill before the prep panel claims room on phones.
  const imageMaxHeight = img.style.maxHeight || '95vh';

  // Top-left, across from the toolbar.
  const caption = captions.some((parts) => parts?.length) ? document.createElement('div') : null;
  if (caption) {
    const toolbarOnTop = isTouchUI || showThumbStrip;
    const buttons = toolbar.children.length;
    const toolbarWidth = buttons * BUTTON_SIZE + (buttons - 1) * TOOLBAR_GAP;
    caption.style.cssText = `
      ${PANEL_STYLE}
      position: fixed; top: 16px; left: 16px;
      max-width: calc(100vw - 32px - ${toolbarOnTop ? toolbarWidth + 12 : 0}px);
      min-height: 36px;
      display: flex; flex-wrap: wrap; align-items: center;
      padding: 6px 12px;
      font-size: 13px; line-height: 1.4;
    `;
  }

  const renderCaption = (index) => {
    if (!caption) return;
    const parts = captions[index] ?? [];
    caption.style.visibility = parts.length ? 'visible' : 'hidden';
    caption.replaceChildren();
    parts.forEach((part, i) => {
      if (part.note) {
        const note = document.createElement('p');
        note.textContent = part.label;
        note.style.cssText = `
          flex-basis: 100%;
          margin: 4px 0 2px;
          max-width: 46ch;
          font-style: italic;
          color: rgba(255,255,255,0.85);
        `;
        caption.append(note);
        return;
      }
      if (i > 0) {
        const separator = document.createElement('span');
        separator.textContent = '·';
        separator.setAttribute('aria-hidden', 'true');
        separator.style.cssText = 'margin: 0 0.5em; opacity: 0.6;';
        caption.append(separator);
      }
      if (part.value === undefined) {
        const text = document.createElement(part.cite ? 'cite' : 'span');
        text.textContent = part.label;
        if (part.cite) text.style.color = '#fff';
        caption.append(text);
        return;
      }
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = part.label;
      if (part.actionLabel) {
        btn.title = part.actionLabel;
        // The title never shows on touch, and the button closes the viewer.
        btn.setAttribute('aria-label', `${part.label}: ${part.actionLabel}`);
      }
      // Padding grows the tap target; the matching negative margin keeps the line height.
      btn.style.cssText = `
        padding: 8px 0; margin: -8px 0;
        background: none; border: 0;
        font: inherit; color: #fff;
        cursor: pointer;
        text-decoration: underline;
        text-decoration-color: rgba(255,255,255,0.4);
        text-underline-offset: 3px;
        touch-action: manipulation;
        -webkit-tap-highlight-color: transparent;
      `;
      btn.addEventListener('mouseenter', () => {
        btn.style.textDecorationColor = '#fff';
      });
      btn.addEventListener('mouseleave', () => {
        btn.style.textDecorationColor = 'rgba(255,255,255,0.4)';
      });
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        close();
        onCaptionSelect?.(part.value);
      });
      caption.append(btn);
    });
  };

  // Prep work for the current piece: the finished image first, then its sketches and
  // studies. Picking one swaps the main image without moving to another piece.
  const hasPrep = prep.some((items) => items?.length);
  const prepPanel = hasPrep ? document.createElement('div') : null;
  const prepButtons = [];
  let currentStage = 0;
  const PREP_HEADING_ID = 'image-zoom-prep-heading';
  if (prepPanel) {
    prepPanel.setAttribute('role', 'group');
    prepPanel.setAttribute('aria-labelledby', PREP_HEADING_ID);
    prepPanel.style.cssText = `
      ${PANEL_STYLE}
      position: fixed; top: 16px; left: 16px;
      max-width: calc(100vw - 32px);
      display: flex; flex-direction: column; gap: 6px;
      padding: 8px 10px 6px;
    `;
  }

  // Arrow keys switch stages with focus elsewhere, so the change is announced.
  const stageStatus = document.createElement('div');
  stageStatus.setAttribute('role', 'status');
  stageStatus.style.cssText = `
    position: fixed; width: 1px; height: 1px; overflow: hidden;
    clip-path: inset(50%); white-space: nowrap;
  `;

  // Under the caption on wide screens. Phones have no room beside the artwork, so there
  // it sits above the thumbnail strip and the image is fitted into the space above it.
  const positionPrepPanel = () => {
    if (!prepPanel) return;
    const shown = prepPanel.style.display !== 'none';
    if (window.matchMedia('(max-width: 767px)').matches) {
      const strip = thumbStrip?.getBoundingClientRect();
      prepPanel.style.top = 'auto';
      prepPanel.style.bottom = `${strip?.height ? window.innerHeight - strip.top + 8 : 16}px`;
      const reserve = shown ? window.innerHeight - prepPanel.getBoundingClientRect().top + 8 : 0;
      modal.style.boxSizing = 'border-box';
      modal.style.paddingBottom = reserve ? `${reserve}px` : '';
      img.style.maxHeight = reserve ? `${window.innerHeight - reserve - 16}px` : imageMaxHeight;
    } else {
      const captionRect = caption?.style.visibility === 'hidden' ? null : caption?.getBoundingClientRect();
      prepPanel.style.bottom = 'auto';
      prepPanel.style.top = `${captionRect?.height ? captionRect.bottom + 8 : 16}px`;
      modal.style.paddingBottom = '';
      img.style.maxHeight = imageMaxHeight;
    }
    fitImageToBox();
  };

  const updatePrepState = () => {
    prepButtons.forEach((btn, i) => {
      const isActive = i === currentStage;
      const thumb = btn.firstChild;
      thumb.style.opacity = isActive ? '1' : '0.6';
      thumb.style.borderColor = isActive ? 'rgba(255,255,255,0.95)' : 'rgba(255,255,255,0.35)';
      btn.style.color = isActive ? '#fff' : '';
      if (isActive) btn.setAttribute('aria-current', 'true');
      else btn.removeAttribute('aria-current');
    });
  };

  const renderPrep = (index) => {
    if (!prepPanel) return;
    const items = prep[index] ?? [];
    prepButtons.length = 0;
    prepPanel.replaceChildren();
    prepPanel.style.display = items.length ? 'flex' : 'none';
    if (!items.length) {
      positionPrepPanel();
      return;
    }

    const heading = document.createElement('span');
    heading.id = PREP_HEADING_ID;
    heading.textContent = 'Prep work';
    heading.style.cssText = 'font-size: 11px; letter-spacing: 0.16em; text-transform: uppercase;';
    const row = document.createElement('div');
    row.style.cssText = 'display: flex; gap: 8px; overflow-x: auto; scrollbar-width: thin;';
    prepPanel.append(heading, row);

    const stages = [
      { previewSrc: previewSrcs[index] || srcs[index], label: 'Finished' },
      ...items,
    ];
    stages.forEach((stage, i) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.setAttribute('aria-label', i === 0 ? 'Show the finished piece' : `Show ${stage.label}`);
      btn.style.cssText = `
        display: flex; flex-direction: column; align-items: center; gap: 3px;
        padding: 0; background: none; border: 0;
        color: inherit; font: inherit; font-size: 11px;
        cursor: pointer; flex: 0 0 auto;
        touch-action: manipulation;
        -webkit-tap-highlight-color: transparent;
      `;
      const thumb = document.createElement('img');
      thumb.src = stage.previewSrc;
      thumb.alt = '';
      thumb.decoding = 'async';
      thumb.style.cssText = `
        width: 48px; height: 48px; object-fit: cover; display: block;
        border: 1px solid rgba(255,255,255,0.35);
        border-radius: ${CONTROL_RADIUS};
        transition: border-color 0.12s ease, opacity 0.12s ease;
      `;
      const label = document.createElement('span');
      label.textContent = stage.label;
      label.style.cssText = 'max-width: 64px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;';
      btn.append(thumb, label);
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        showStage(i);
      });
      row.append(btn);
      prepButtons.push(btn);
    });
    updatePrepState();
    positionPrepPanel();
  };

  let scale = 1;
  let tx = 0;
  let ty = 0;
  const BUTTON_STEP = 1.1;
  const CLICK_SCALE = 2.2;
  // Trackpad pinch deltas are small and continuous; this maps a full gesture to
  // roughly the same travel a pinch produces elsewhere on the platform.
  const WHEEL_ZOOM_SENSITIVITY = 0.01;
  // Caps any single wheel event at ~1.6x so a mouse notch steps instead of leaping.
  const WHEEL_ZOOM_MAX_STEP = 50;
  const MIN_SCALE = 1;
  const MAX_SCALE = 8;
  const EPSILON = 0.001;
  const SWIPE_RELEASE_CLOSE_MIN = 22;
  const SWIPE_CLAMP_DISTANCE = 220;
  const SWIPE_TRAVEL_DISTANCE = 260;
  const SWIPE_RESET_TRANSITION = 'transform 0.22s cubic-bezier(0.16, 1, 0.3, 1), opacity 0.22s cubic-bezier(0.16, 1, 0.3, 1)';
  const SWIPE_CLOSE_PHASE1_MS = 110;
  const SWIPE_CLOSE_PHASE2_MS = 90;
  const SWIPE_FADEOUT_VIEWPORT_RATIO = 0.72;
  const SWIPE_FLICK_EXTRA = 96;

  let currentIndex = startIndex;
  const hasNav = srcs.length > 1;
  const thumbButtons = [];

  let dragging = false;
  let dragStartX = 0;
  let dragStartY = 0;
  let txAtDrag = 0;
  let tyAtDrag = 0;
  let didDrag = false;

  let wheelDX = 0;
  let wheelDY = 0;
  let wheelRaf = null;
  let wheelEndTimer = null;
  let swipeResetTimer = null;
  let closeTimer = null;
  let isClosing = false;
  let sourceLoadToken = 0;
  let pinchStartDistance = 0;
  let pinchStartScale = 1;
  let pinchAnchorLX = 0;
  let pinchAnchorLY = 0;
  let pinchBaseLeft = 0;
  let pinchBaseTop = 0;
  let touchMode = null;
  let touchStartX = 0;
  let touchStartY = 0;
  let touchStartTime = 0;
  let swipeDY = 0;
  let lastTapTime = 0;
  let lastTapX = 0;
  let lastTapY = 0;

  const setCursor = () => {
    if (dragging && scale > MIN_SCALE + EPSILON) {
      img.style.cursor = 'grabbing';
      return;
    }
    img.style.cursor = scale > MIN_SCALE + EPSILON ? 'zoom-out' : 'zoom-in';
  };

  const applyTransform = () => {
    img.style.transform = `translate(${tx}px, ${ty}px) scale(${scale})`;
    setCursor();
    btnZoomOut.disabled = scale <= MIN_SCALE;
    btnZoomIn.disabled = scale >= MAX_SCALE;
    btnZoomOut.style.opacity = scale <= MIN_SCALE ? '0.35' : '1';
    btnZoomIn.style.opacity = scale >= MAX_SCALE ? '0.35' : '1';
  };

  const resetViewState = () => {
    scale = 1;
    tx = 0;
    ty = 0;
    applyTransform();
  };

  const constrainTranslation = (currentScale, nextTx, nextTy, nextScale = currentScale) => {
    const rect = img.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const baseLeft = rect.left - tx;
    const baseTop = rect.top - ty;
    const baseWidth = rect.width / currentScale;
    const baseHeight = rect.height / currentScale;
    const nextWidth = baseWidth * nextScale;
    const nextHeight = baseHeight * nextScale;

    let constrainedTx = nextTx;
    let constrainedTy = nextTy;

    if (nextWidth <= vw) {
      constrainedTx = (vw - nextWidth) / 2 - baseLeft;
    } else {
      const minTx = vw - baseLeft - nextWidth;
      const maxTx = -baseLeft;
      constrainedTx = Math.max(minTx, Math.min(maxTx, constrainedTx));
    }

    if (nextHeight <= vh) {
      constrainedTy = (vh - nextHeight) / 2 - baseTop;
    } else {
      const minTy = vh - baseTop - nextHeight;
      const maxTy = -baseTop;
      constrainedTy = Math.max(minTy, Math.min(maxTy, constrainedTy));
    }

    return { tx: constrainedTx, ty: constrainedTy };
  };

  const zoomTo = (nextScale, centerX, centerY) => {
    const rect = img.getBoundingClientRect();
    const currentScale = scale;
    const cx = centerX ?? (rect.left + rect.width / 2);
    const cy = centerY ?? (rect.top + rect.height / 2);
    const lx = (cx - rect.left) / currentScale;
    const ly = (cy - rect.top) / currentScale;
    const newScale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, nextScale));

    const nextTx = cx - lx * newScale - (rect.left - tx);
    const nextTy = cy - ly * newScale - (rect.top - ty);

    if (newScale === MIN_SCALE) {
      scale = newScale;
      tx = 0;
      ty = 0;
    } else {
      const constrained = constrainTranslation(currentScale, nextTx, nextTy, newScale);
      tx = constrained.tx;
      ty = constrained.ty;
      scale = newScale;
    }

    applyTransform();
  };

  const zoomBy = (factor) => zoomTo(scale * factor);

  btnZoomIn.addEventListener('click', (e) => {
    e.stopPropagation();
    zoomBy(BUTTON_STEP);
  });
  btnZoomOut.addEventListener('click', (e) => {
    e.stopPropagation();
    zoomBy(1 / BUTTON_STEP);
  });

  const clampIndex = (index) => Math.max(0, Math.min(srcs.length - 1, index));

  const navBtnStyle = `
    position: fixed;
    top: 50%; transform: translateY(-50%);
    width: 44px; height: 44px;
    background: rgba(255,255,255,0.15);
    backdrop-filter: blur(4px);
    border: 1px solid rgba(255,255,255,0.3);
    border-radius: ${CONTROL_RADIUS};
    color: #fff; font-size: 22px; line-height: 1;
    cursor: pointer;
    display: flex; align-items: center; justify-content: center;
    z-index: 10000;
    touch-action: manipulation;
    -webkit-tap-highlight-color: transparent;
  `;

  let btnPrev = null;
  let btnNext = null;
  let thumbStrip = null;

  const updateNavState = () => {
    if (!hasNav) return;

    const atFirst = currentIndex <= 0;
    const atLast = currentIndex >= srcs.length - 1;

    if (btnPrev) {
      btnPrev.disabled = atFirst;
      btnPrev.style.opacity = atFirst ? '0.35' : '1';
      btnPrev.style.cursor = atFirst ? 'default' : 'pointer';
    }

    if (btnNext) {
      btnNext.disabled = atLast;
      btnNext.style.opacity = atLast ? '0.35' : '1';
      btnNext.style.cursor = atLast ? 'default' : 'pointer';
    }

    thumbButtons.forEach((thumbBtn, i) => {
      const isActive = i === currentIndex;
      thumbBtn.style.opacity = isActive ? '1' : '0.6';
      thumbBtn.style.borderColor = isActive
        ? 'rgba(255,255,255,0.95)'
        : 'rgba(255,255,255,0.35)';
      if (isActive) thumbBtn.setAttribute('aria-current', 'true');
      else thumbBtn.removeAttribute('aria-current');
    });
  };

  const warmNeighbors = (index) => {
    preloadImageZoomSrc(srcs[index]);
    preloadImageZoomSrc(srcs[index - 1]);
    preloadImageZoomSrc(srcs[index + 1]);
  };

  const loadImage = (index, fullSrc, previewSrc, alt) => {
    img.alt = alt;

    if (previewSrc) {
      img.src = previewSrc;
    }

    if (!fullSrc || fullSrc === previewSrc) {
      hideLoadingIndicator();
      warmNeighbors(index);
      return;
    }

    const thisLoadToken = ++sourceLoadToken;
    showLoadingIndicator();
    preloadImageZoomSrc(fullSrc);

    const fullImg = new Image();
    fullImg.decoding = 'async';
    fullImg.onload = () => {
      if (thisLoadToken !== sourceLoadToken) return;
      hideLoadingIndicator();
      img.src = fullSrc;
      warmNeighbors(index);
    };
    fullImg.onerror = () => {
      if (thisLoadToken === sourceLoadToken) hideLoadingIndicator();
      warmNeighbors(index);
    };
    fullImg.src = fullSrc;

    if (fullImg.complete) {
      fullImg.onload?.();
    }
  };

  const loadFinished = (index) =>
    loadImage(index, srcs[index], previewSrcs[index] || srcs[index], alts[index] || `Image ${index + 1} of ${srcs.length}`);

  const setImageSourceForIndex = (index) => {
    // Re-rendering the panels removes whatever button had focus, so hand it to Close.
    const hadFocus = [caption, prepPanel].some((panel) => panel?.contains(document.activeElement));
    currentStage = 0;
    renderCaption(index);
    renderPrep(index);
    loadFinished(index);
    if (hadFocus) btnClose.focus({ preventScroll: true });
  };

  function showStage(stage) {
    const items = prep[currentIndex] ?? [];
    const count = items.length + 1;
    currentStage = ((stage % count) + count) % count;
    resetViewState();
    if (currentStage === 0) {
      loadFinished(currentIndex);
    } else {
      const item = items[currentStage - 1];
      loadImage(currentIndex, item.src, item.previewSrc, item.alt);
    }
    updatePrepState();
    const name = currentStage === 0 ? 'Finished' : items[currentStage - 1].label;
    stageStatus.textContent = `${name}, ${currentStage + 1} of ${count}`;
  }

  const setCurrentIndex = (nextIndex) => {
    const clamped = clampIndex(nextIndex);
    const didChange = clamped !== currentIndex;
    currentIndex = clamped;

    if (didChange || img.src !== srcs[currentIndex]) {
      resetViewState();
      setImageSourceForIndex(currentIndex);
    }

    updateNavState();

    if (didChange) {
      onIndexChange?.(currentIndex);
    }
  };

  const navigate = (delta) => {
    setCurrentIndex(currentIndex + delta);
  };

  if (hasNav) {
    btnPrev = document.createElement('button');
    btnPrev.type = 'button';
    btnPrev.textContent = '❮';
    btnPrev.setAttribute('aria-label', 'Previous image');
    btnPrev.style.cssText = navBtnStyle + 'left: 8px;';
    btnPrev.addEventListener('mouseenter', () => {
      btnPrev.style.background = 'rgba(255,255,255,0.3)';
    });
    btnPrev.addEventListener('mouseleave', () => {
      btnPrev.style.background = 'rgba(255,255,255,0.15)';
    });
    btnPrev.addEventListener('click', (e) => {
      e.stopPropagation();
      navigate(-1);
    });

    btnNext = document.createElement('button');
    btnNext.type = 'button';
    btnNext.textContent = '❯';
    btnNext.setAttribute('aria-label', 'Next image');
    btnNext.style.cssText = navBtnStyle + 'right: 8px;';
    btnNext.addEventListener('mouseenter', () => {
      btnNext.style.background = 'rgba(255,255,255,0.3)';
    });
    btnNext.addEventListener('mouseleave', () => {
      btnNext.style.background = 'rgba(255,255,255,0.15)';
    });
    btnNext.addEventListener('click', (e) => {
      e.stopPropagation();
      navigate(1);
    });

    thumbStrip = document.createElement('div');
    thumbStrip.style.cssText = `
      position: fixed;
      left: 50%; bottom: 14px;
      transform: translateX(-50%);
      display: flex;
      gap: 8px;
      max-width: min(76vw, 720px);
      padding: 6px 8px;
      overflow-x: auto;
      overflow-y: hidden;
      border-radius: 8px;
      background: rgba(0,0,0,0.35);
      backdrop-filter: blur(4px);
      z-index: 10000;
      scrollbar-width: thin;
    `;

    srcs.forEach((src, i) => {
      const thumbBtn = document.createElement('button');
      thumbBtn.type = 'button';
      thumbBtn.style.cssText = `
        width: 42px; height: 42px;
        border: 1px solid rgba(255,255,255,0.35);
        border-radius: ${CONTROL_RADIUS};
        overflow: hidden;
        padding: 0;
        background: transparent;
        cursor: pointer;
        flex: 0 0 auto;
        transition: opacity 0.12s ease, border-color 0.12s ease;
      `;

      const thumbImg = document.createElement('img');
      // Use the already-optimized preview asset (same one the grid rendered,
      // so it's likely already cached) instead of the full-resolution src —
      // downloading every full image just for a 42px thumbnail was the main
      // thing making the modal feel slow to open.
      thumbImg.src = previewSrcs[i] || src;
      thumbImg.alt = '';
      thumbBtn.setAttribute('aria-label', `Show image ${i + 1} of ${srcs.length}`);
      thumbImg.loading = 'lazy';
      thumbImg.decoding = 'async';
      thumbImg.style.cssText = `
        width: 100%; height: 100%;
        object-fit: cover;
        display: block;
      `;

      thumbBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        setCurrentIndex(i);
      });

      thumbBtn.appendChild(thumbImg);
      thumbStrip.appendChild(thumbBtn);
      thumbButtons.push(thumbBtn);
    });
  }

  const startPan = (clientX, clientY) => {
    dragging = true;
    didDrag = false;
    dragStartX = clientX;
    dragStartY = clientY;
    txAtDrag = tx;
    tyAtDrag = ty;
    img.style.transition = 'none';
  };

  const distanceBetweenTouches = (touchA, touchB) => {
    const dx = touchA.clientX - touchB.clientX;
    const dy = touchA.clientY - touchB.clientY;
    return Math.hypot(dx, dy);
  };

  const midpointBetweenTouches = (touchA, touchB) => ({
    x: (touchA.clientX + touchB.clientX) / 2,
    y: (touchA.clientY + touchB.clientY) / 2,
  });

  const beginPinch = (touchA, touchB) => {
    const midpoint = midpointBetweenTouches(touchA, touchB);
    const rect = img.getBoundingClientRect();
    pinchStartDistance = distanceBetweenTouches(touchA, touchB);
    pinchStartScale = scale;
    pinchAnchorLX = (midpoint.x - rect.left) / scale;
    pinchAnchorLY = (midpoint.y - rect.top) / scale;
    pinchBaseLeft = rect.left - tx;
    pinchBaseTop = rect.top - ty;
  };

  const resetSwipeVisual = () => {
    if (!isTouchUI) return;
    if (swipeResetTimer !== null) {
      window.clearTimeout(swipeResetTimer);
      swipeResetTimer = null;
    }
    modal.style.transition = SWIPE_RESET_TRANSITION;
    modal.style.transform = '';
    modal.style.opacity = '';
    topFade.style.opacity = '0.22';
    swipeResetTimer = window.setTimeout(() => {
      modal.style.transition = '';
      swipeResetTimer = null;
    }, 220);
  };

  const setSwipeVisual = (progress) => {
    const easedProgress = 1 - Math.pow(1 - progress, 0.45);
    const travel = easedProgress * SWIPE_TRAVEL_DISTANCE;
    const fade = Math.max(0.34, 1 - travel / 360);
    modal.style.transform = `translateY(${travel}px)`;
    modal.style.opacity = String(fade);
    topFade.style.opacity = String(Math.min(0.98, 0.22 + easedProgress * 0.72));
  };

  const runSwipeCloseFlick = () => {
    const fadeOutY = Math.round(window.innerHeight * SWIPE_FADEOUT_VIEWPORT_RATIO);
    const flickY = window.innerHeight + SWIPE_FLICK_EXTRA;

    // Phase 1: fade out before reaching screen bottom.
    modal.style.transition = `transform ${SWIPE_CLOSE_PHASE1_MS}ms cubic-bezier(0.24, 0.92, 0.28, 1), opacity 95ms cubic-bezier(0.4, 0, 1, 1)`;
    modal.style.transform = `translateY(${fadeOutY}px)`;
    modal.style.opacity = '0';
    topFade.style.opacity = '1';

    closeTimer = window.setTimeout(() => {
      if (isClosing) {
        closeTimer = null;
        return;
      }

      // Phase 2: short flick downward while invisible.
      modal.style.transition = `transform ${SWIPE_CLOSE_PHASE2_MS}ms cubic-bezier(0.2, 0.82, 0.35, 1)`;
      modal.style.transform = `translateY(${flickY}px)`;

      closeTimer = window.setTimeout(() => {
        close();
        closeTimer = null;
      }, SWIPE_CLOSE_PHASE2_MS);
    }, SWIPE_CLOSE_PHASE1_MS);
  };

  const movePan = (clientX, clientY) => {
    if (!dragging) return;
    const dx = clientX - dragStartX;
    const dy = clientY - dragStartY;
    if (Math.abs(dx) > 2 || Math.abs(dy) > 2) didDrag = true;

    const constrained = constrainTranslation(scale, txAtDrag + dx, tyAtDrag + dy);
    tx = constrained.tx;
    ty = constrained.ty;
    applyTransform();
  };

  const stopDrag = () => {
    if (!dragging) return;
    dragging = false;
    img.style.transition = 'transform 0.15s ease';
    setCursor();
  };

  const flushWheelPan = () => {
    wheelRaf = null;
    if (wheelDX === 0 && wheelDY === 0) return;

    const prevTx = tx;
    const prevTy = ty;
    const constrained = constrainTranslation(scale, tx - wheelDX, ty - wheelDY);
    tx = constrained.tx;
    ty = constrained.ty;
    wheelDX = 0;
    wheelDY = 0;

    if (Math.abs(tx - prevTx) > 0.5 || Math.abs(ty - prevTy) > 0.5) {
      didDrag = true;
    }

    applyTransform();
  };

  // The 0.15s ease that makes button zooming feel smooth reads as lag during a
  // continuous gesture, so drop it for the duration and restore once idle.
  const suspendTransitionWhileWheeling = () => {
    img.style.transition = 'none';
    if (wheelEndTimer !== null) window.clearTimeout(wheelEndTimer);
    wheelEndTimer = window.setTimeout(() => {
      wheelEndTimer = null;
      if (!dragging) img.style.transition = 'transform 0.15s ease';
    }, 80);
  };

  const onWheel = (e) => {
    // Trackpad pinch (and ⌘/ctrl + scroll) surface as wheel events with
    // ctrlKey set — the platform convention for "zoom, don't scroll".
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      suspendTransitionWhileWheeling();
      const zoomUnit = e.deltaMode === 1 ? 16 : (e.deltaMode === 2 ? window.innerHeight : 1);
      // Trackpad pinches arrive as many small deltas, but one mouse-wheel notch
      // can be 100+ at once; clamp so a notch steps rather than leaps.
      const zoomDelta = Math.max(
        -WHEEL_ZOOM_MAX_STEP,
        Math.min(WHEEL_ZOOM_MAX_STEP, e.deltaY * zoomUnit)
      );
      // Exponential so each notch is a constant ratio; zooming out then back in
      // by the same distance returns to where you started.
      zoomTo(scale * Math.exp(-zoomDelta * WHEEL_ZOOM_SENSITIVITY), e.clientX, e.clientY);
      didDrag = true;
      return;
    }

    if (scale <= MIN_SCALE + EPSILON) return;
    e.preventDefault();

    suspendTransitionWhileWheeling();

    const unit = e.deltaMode === 1 ? 16 : (e.deltaMode === 2 ? window.innerHeight : 1);
    wheelDX += e.deltaX * unit;
    wheelDY += e.deltaY * unit;

    if (wheelRaf === null) {
      wheelRaf = window.requestAnimationFrame(flushWheelPan);
    }
  };
  modal.addEventListener('wheel', onWheel, { passive: false });

  const onKeyDown = (e) => {
    if (e.key === 'Escape') {
      close();
      return;
    }
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && prep[currentIndex]?.length) {
      e.preventDefault();
      showStage(currentStage + (e.key === 'ArrowDown' ? 1 : -1));
      return;
    }
    if (!hasNav) return;
    if (e.key === 'ArrowLeft') navigate(-1);
    if (e.key === 'ArrowRight') navigate(1);
  };
  document.addEventListener('keydown', onKeyDown);

  const close = () => {
    if (isClosing) return;
    isClosing = true;

    window.removeEventListener('mousemove', onMouseMove);
    window.removeEventListener('mouseup', stopDrag);
    window.removeEventListener('mouseleave', stopDrag);
    window.removeEventListener('touchmove', onTouchMove);
    window.removeEventListener('touchend', onTouchEnd);
    window.removeEventListener('touchcancel', onTouchCancel);
    window.removeEventListener('resize', setModalHeight);
    window.removeEventListener('resize', fitImageToBox);
    window.removeEventListener('resize', positionPrepPanel);
    modal.removeEventListener('wheel', onWheel);
    document.removeEventListener('keydown', onKeyDown);

    if (wheelRaf !== null) {
      window.cancelAnimationFrame(wheelRaf);
      wheelRaf = null;
    }
    if (wheelEndTimer !== null) {
      window.clearTimeout(wheelEndTimer);
      wheelEndTimer = null;
    }
    if (swipeResetTimer !== null) {
      window.clearTimeout(swipeResetTimer);
      swipeResetTimer = null;
    }
    if (closeTimer !== null) {
      window.clearTimeout(closeTimer);
      closeTimer = null;
    }
    if (loadingDelayTimer !== null) {
      window.clearTimeout(loadingDelayTimer);
      loadingDelayTimer = null;
    }
    stopTrackingLoadingIndicator();
    spinAnimation?.cancel();

    btnPrev?.remove();
    btnNext?.remove();
    thumbStrip?.remove();
    topFade.remove();
    caption?.remove();
    prepPanel?.remove();
    loadingIndicator.remove();
    document.body.style.overflow = '';
    toolbar.remove();
    modal.remove();
    dialog.remove();
    inertedSiblings.forEach((el) => { el.inert = false; });
    opener?.focus?.({ preventScroll: true });

    onClose?.();
  };

  btnClose.addEventListener('click', (e) => {
    e.stopPropagation();
    close();
  });

  img.addEventListener('click', (e) => {
    if (isTouchUI) return;
    e.stopPropagation();
    if (didDrag) {
      didDrag = false;
      return;
    }

    if (scale <= MIN_SCALE + EPSILON) {
      zoomTo(CLICK_SCALE, e.clientX, e.clientY);
      return;
    }

    zoomTo(MIN_SCALE);
  });

  const onMouseDown = (e) => {
    if (scale <= MIN_SCALE) return;
    e.preventDefault();
    startPan(e.clientX, e.clientY);
    setCursor();
  };

  const onMouseMove = (e) => {
    if (!dragging) return;
    movePan(e.clientX, e.clientY);
    setCursor();
  };

  img.addEventListener('mousedown', onMouseDown);
  window.addEventListener('mousemove', onMouseMove);
  window.addEventListener('mouseup', stopDrag);
  window.addEventListener('mouseleave', stopDrag);

  const onTouchStart = (e) => {
    if (e.touches.length === 2) {
      e.preventDefault();
      touchMode = 'pinch';
      didDrag = true;
      beginPinch(e.touches[0], e.touches[1]);
      return;
    }

    if (e.touches.length !== 1) return;
    e.preventDefault();

    const touch = e.touches[0];
    touchStartX = touch.clientX;
    touchStartY = touch.clientY;
    touchStartTime = Date.now();
    swipeDY = 0;

    if (scale > MIN_SCALE + EPSILON) {
      touchMode = 'pan';
      startPan(touch.clientX, touch.clientY);
      return;
    }

    touchMode = 'swipe';
  };

  const onTouchMove = (e) => {
    if (touchMode === 'pinch' && e.touches.length === 2) {
      e.preventDefault();
      if (pinchStartDistance <= 0) return;

      const nextDistance = distanceBetweenTouches(e.touches[0], e.touches[1]);
      const midpoint = midpointBetweenTouches(e.touches[0], e.touches[1]);
      const nextScale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, pinchStartScale * (nextDistance / pinchStartDistance)));
      let nextTx = midpoint.x - pinchAnchorLX * nextScale - pinchBaseLeft;
      let nextTy = midpoint.y - pinchAnchorLY * nextScale - pinchBaseTop;

      if (nextScale === MIN_SCALE) {
        nextTx = 0;
        nextTy = 0;
      } else {
        const constrained = constrainTranslation(scale, nextTx, nextTy, nextScale);
        nextTx = constrained.tx;
        nextTy = constrained.ty;
      }

      scale = nextScale;
      tx = nextTx;
      ty = nextTy;
      applyTransform();
      return;
    }

    if (e.touches.length !== 1) return;
    e.preventDefault();

    const touch = e.touches[0];
    if (touchMode === 'pan') {
      movePan(touch.clientX, touch.clientY);
      return;
    }

    if (touchMode !== 'swipe' || scale > MIN_SCALE + EPSILON) return;
    const dy = touch.clientY - touchStartY;
    const dx = touch.clientX - touchStartX;
    if (dy <= 0 || Math.abs(dx) > Math.abs(dy)) return;

    swipeDY = dy;
    const clamped = Math.min(SWIPE_CLAMP_DISTANCE, dy);
    const progress = clamped / SWIPE_CLAMP_DISTANCE;
    setSwipeVisual(progress);
  };

  const onTouchEnd = () => {
    const now = Date.now();
    const tapDuration = now - touchStartTime;
    const movedX = Math.abs(lastTapX - touchStartX);
    const movedY = Math.abs(lastTapY - touchStartY);

    if (touchMode === 'swipe') {
      if (swipeDY > SWIPE_RELEASE_CLOSE_MIN) {
        runSwipeCloseFlick();
        return;
      }
      resetSwipeVisual();

      const isQuickTap = swipeDY < 12 && tapDuration < 280;
      const isDoubleTap = isQuickTap && (now - lastTapTime) < 320 && movedX < 24 && movedY < 24;
      if (isDoubleTap) {
        if (scale <= MIN_SCALE + EPSILON) {
          zoomTo(CLICK_SCALE, touchStartX, touchStartY);
        } else {
          zoomTo(MIN_SCALE);
        }
        lastTapTime = 0;
      } else if (isQuickTap) {
        lastTapTime = now;
        lastTapX = touchStartX;
        lastTapY = touchStartY;
      }
    }

    if (touchMode === 'pinch') {
      pinchStartDistance = 0;
    }

    touchMode = null;
    swipeDY = 0;
    stopDrag();
  };

  const onTouchCancel = () => {
    touchMode = null;
    pinchStartDistance = 0;
    swipeDY = 0;
    resetSwipeVisual();
    stopDrag();
  };

  img.addEventListener('touchstart', onTouchStart, { passive: false });
  window.addEventListener('touchmove', onTouchMove, { passive: false });
  window.addEventListener('touchend', onTouchEnd);
  window.addEventListener('touchcancel', onTouchCancel);

  modal.addEventListener('click', (e) => {
    if (didDrag) {
      didDrag = false;
      return;
    }
    if (e.target === modal) close();
  });

  modal.appendChild(img);
  modal.appendChild(topFade);
  setCurrentIndex(currentIndex);

  if (hasNav) {
    dialog.append(btnPrev, btnNext, thumbStrip);
  }
  dialog.append(toolbar);
  if (caption) dialog.append(caption);
  if (prepPanel) {
    dialog.append(prepPanel, stageStatus);
    window.addEventListener('resize', positionPrepPanel);
  }
  dialog.append(loadingIndicator, modal);

  // inert keeps Tab and screen readers inside the viewer, which aria-modal alone doesn't.
  const show = () => {
    document.body.appendChild(dialog);
    for (const el of document.body.children) {
      if (el === dialog || el.inert) continue;
      el.inert = true;
      inertedSiblings.push(el);
    }
    btnClose.focus({ preventScroll: true });
    positionPrepPanel();
  };

  return { show };
};

export function openImageZoom(src, {
  srcs = [],
  startIndex = 0,
  previewSrc,
  previewSrcs = [],
  alts = [],
  captions = [],
  prep = [],
  onCaptionSelect,
  onIndexChange,
  onClose,
} = {}) {
  const allSrcs = srcs.length > 0 ? srcs : [src];
  const idx = srcs.length > 0 ? startIndex : 0;
  const allPreviewSrcs = srcs.length > 0
    ? previewSrcs
    : [previewSrc || src];
  const { show } = createModal({
    srcs: allSrcs,
    startIndex: idx,
    previewSrcs: allPreviewSrcs,
    alts,
    captions,
    prep,
    onCaptionSelect,
    onIndexChange,
    onClose,
  });
  show();
}

export function initImageZoom() {
  if (typeof window === 'undefined') return;
  if (window.__imageZoomInitialized) return;
  window.__imageZoomInitialized = true;

  const maybePreloadFromTarget = (target) => {
    const el = target?.closest?.('img.zoomable');
    if (!el) return;
    preloadImageZoomSrc(el.dataset.zoomSrc || el.currentSrc || el.src);
  };

  document.addEventListener('pointerenter', (e) => {
    if (e.pointerType !== 'mouse') return;
    maybePreloadFromTarget(e.target);
  }, true);

  document.addEventListener('touchstart', (e) => {
    maybePreloadFromTarget(e.target);
  }, { passive: true });

  document.addEventListener('mousedown', (e) => {
    maybePreloadFromTarget(e.target);
  }, true);

  document.addEventListener('click', (e) => {
    const el = e.target.closest('img.zoomable');
    if (!el) return;
    openImageZoom(el.dataset.zoomSrc || el.currentSrc || el.src, {
      previewSrc: el.currentSrc || el.src,
      alts: [el.alt],
    });
  });
}

if (typeof window !== 'undefined') {
  if (document.readyState === 'loading') {
    window.addEventListener('DOMContentLoaded', () => {
      initImageZoom();
    }, { once: true });
  } else {
    initImageZoom();
  }
  window.openImageZoom = openImageZoom;
  window.preloadImageZoomSrc = preloadImageZoomSrc;
}