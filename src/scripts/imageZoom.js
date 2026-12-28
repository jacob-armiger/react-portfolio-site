// Full-screen image viewer, opened with window.openImageZoom().
// Mouse and trackpad: click, wheel, pinch or +/− to zoom, drag to pan.
// Touch: pinch or double tap to zoom, swipe sideways to change image, swipe down to close.

const imagePreloadCache = new Set();

function preloadImage(src) {
  if (!src || imagePreloadCache.has(src)) return;
  imagePreloadCache.add(src);
  const preloadImg = new Image();
  preloadImg.decoding = 'async';
  preloadImg.src = src;
}

window.openImageZoom = ({
  srcs,
  startIndex = 0,
  previewSrcs = [],
  mediumSrcs = [],
  alts = [],
  captions = [],
  prep = [],
  onCaptionSelect,
  onIndexChange,
  onClose,
}) => {
  const opener = document.activeElement;
  // Aborted on close, which removes every window and document listener at once.
  const listeners = new AbortController();
  const { signal } = listeners;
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
  const ZOOM_TRANSITION = 'transform 0.15s ease';

  const modal = document.createElement('div');
  modal.style.cssText = `
    position: fixed;
    top: 0; left: 0; right: 0;
    display: flex; align-items: center; justify-content: center;
    box-sizing: border-box;
    background: rgb(13,13,12);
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
    opacity: 0;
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
  window.addEventListener('resize', setModalHeight, { signal });

  document.body.style.overflow = 'hidden';

  const img = document.createElement('img');
  img.decoding = 'async';
  // Otherwise dragging it unzoomed picks it up as a file.
  img.draggable = false;
  // The main image is what the user is looking at — make sure it's
  // prioritized over the (already-lightweight) thumbnail strip requests.
  img.fetchPriority = 'high';
  img.style.cssText = `
    max-width: 95vw; max-height: 95vh;
    object-fit: contain;
    transform-origin: 0 0;
    user-select: none;
    transition: ${ZOOM_TRANSITION};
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

  const DIM = 'rgba(255,255,255,0.62)';
  const plainButton = (btn, style) => {
    btn.type = 'button';
    btn.style.cssText = `
      background: none; border: 0; padding: 0;
      color: ${DIM};
      line-height: 1;
      cursor: pointer;
      display: flex; align-items: center; justify-content: center;
      transition: color 0.12s ease;
      touch-action: manipulation;
      -webkit-tap-highlight-color: transparent;
      ${style}
    `;
    btn.addEventListener('mouseenter', () => {
      if (!btn.disabled) btn.style.color = '#fff';
    });
    btn.addEventListener('mouseleave', () => {
      btn.style.color = DIM;
    });
    return btn;
  };

  const makeBtn = (glyph, name) => {
    const btn = plainButton(
      document.createElement('button'),
      `width: ${BUTTON_SIZE}px; height: ${BUTTON_SIZE}px; font-size: 22px;`
    );
    btn.textContent = glyph;
    btn.setAttribute('aria-label', name);
    return btn;
  };

  const btnZoomIn = makeBtn('+', 'Zoom in');
  const btnZoomOut = makeBtn('−', 'Zoom out');
  const btnClose = makeBtn('×', 'Close');
  const isTouchUI = window.matchMedia('(pointer: coarse)').matches;
  toolbar.style.top = '12px';
  toolbar.style.right = '12px';
  toolbar.style.bottom = 'auto';
  if (isTouchUI) {
    toolbar.append(btnClose);
  } else {
    toolbar.append(btnZoomIn, btnZoomOut, btnClose);
  }

  // The piece's details and prep work, top-left across from the toolbar. The image is
  // fitted below them rather than under them, so they need no backing panel.
  const hasPrep = prep.some((items) => items?.length);
  const hasCaptions = captions.some((parts) => parts?.length);
  const info = hasCaptions || hasPrep ? document.createElement('div') : null;
  if (info) {
    const buttons = toolbar.children.length;
    const toolbarWidth = buttons * BUTTON_SIZE + (buttons - 1) * TOOLBAR_GAP;
    info.style.cssText = `
      position: fixed; top: 16px; left: 20px;
      max-width: calc(100vw - 40px - ${toolbarWidth + 12}px);
      display: flex; flex-direction: column; gap: 12px;
      color: ${DIM};
      font-family: var(--font-serif, serif);
      z-index: 10000;
    `;
  }
  const caption = hasCaptions ? document.createElement('div') : null;
  if (caption) {
    caption.style.cssText = 'font-size: 13px; line-height: 1.45;';
    info.append(caption);
  }

  const renderCaption = (index) => {
    if (!caption) return;
    const parts = captions[index] ?? [];
    caption.style.display = parts.length ? '' : 'none';
    caption.replaceChildren();
    const title = parts.find((part) => part.cite);
    if (title) {
      const cite = document.createElement('cite');
      cite.textContent = title.label;
      cite.style.cssText = 'display: block; margin-bottom: 2px; font-size: 17px; line-height: 1.3; color: #fff;';
      caption.append(cite);
    }
    const meta = document.createElement('div');
    caption.append(meta);
    parts.filter((part) => !part.cite).forEach((part, i) => {
      if (part.note) {
        const note = document.createElement('p');
        note.textContent = part.label;
        note.style.cssText = `
          margin: 6px 0 0;
          max-width: 46ch;
          font-style: italic;
          color: rgba(255,255,255,0.82);
        `;
        caption.append(note);
        return;
      }
      if (i > 0) {
        const separator = document.createElement('span');
        separator.textContent = '·';
        separator.setAttribute('aria-hidden', 'true');
        separator.style.cssText = 'margin: 0 0.5em; opacity: 0.6;';
        meta.append(separator);
      }
      if (part.value === undefined) {
        const text = document.createElement('span');
        text.textContent = part.label;
        meta.append(text);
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
        font: inherit; color: rgba(255,255,255,0.88);
        cursor: pointer;
        text-decoration: underline;
        text-decoration-color: rgba(255,255,255,0.3);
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
      meta.append(btn);
    });
  };

  // Prep work for the current piece: the finished image first, then its sketches and
  // studies. Picking one swaps the main image without moving to another piece.
  const prepPanel = hasPrep ? document.createElement('div') : null;
  const prepButtons = [];
  let currentStage = 0;
  const PREP_HEADING_ID = 'image-zoom-prep-heading';
  if (prepPanel) {
    prepPanel.setAttribute('role', 'group');
    prepPanel.setAttribute('aria-labelledby', PREP_HEADING_ID);
    prepPanel.style.cssText = 'display: flex; flex-direction: column; gap: 6px;';
    info.append(prepPanel);
  }

  // Arrow keys switch stages with focus elsewhere, so the change is announced.
  const stageStatus = document.createElement('div');
  stageStatus.setAttribute('role', 'status');
  stageStatus.style.cssText = `
    position: fixed; width: 1px; height: 1px; overflow: hidden;
    clip-path: inset(50%); white-space: nowrap;
  `;

  // Fits the image between the info and toolbar above and the thumbnail strip below.
  const layout = () => {
    if (!dialog.isConnected) return;
    const top = Math.max(
      toolbar.getBoundingClientRect().bottom,
      info ? info.getBoundingClientRect().bottom : 0
    ) + 12;
    const bottom = thumbStrip ? window.innerHeight - thumbStrip.getBoundingClientRect().top + 8 : 16;
    modal.style.paddingTop = `${top}px`;
    modal.style.paddingBottom = `${bottom}px`;
    img.style.maxHeight = `${Math.max(120, window.innerHeight - top - bottom)}px`;
    // On a pointer screen the arrows sit beside the artwork rather than on it.
    img.style.maxWidth = hasNav && !isTouchUI ? 'calc(100vw - 128px)' : 'calc(100vw - 24px)';
    fitImageToBox();
  };

  const updatePrepState = () => {
    prepButtons.forEach((btn, i) => {
      const isActive = i === currentStage;
      const thumb = btn.firstChild;
      thumb.style.opacity = isActive ? '1' : '0.55';
      thumb.style.borderColor = isActive ? 'rgba(255,255,255,0.9)' : 'transparent';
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
    if (!items.length) return;

    const heading = document.createElement('span');
    heading.id = PREP_HEADING_ID;
    heading.textContent = 'Prep work';
    heading.style.cssText = 'font-size: 11px; letter-spacing: 0.14em; text-transform: uppercase;';
    const row = document.createElement('div');
    row.style.cssText = 'display: flex; gap: 8px; overflow-x: auto; scrollbar-width: thin; touch-action: pan-x; overscroll-behavior: contain;';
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
        width: 44px; height: 44px; object-fit: cover; display: block;
        border: 1px solid transparent;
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
  // A release closes or changes image past the distance, or past the shorter one when flicked.
  const SWIPE_CLOSE_DISTANCE = 90;
  const SWIPE_NAV_DISTANCE = 60;
  const SWIPE_FLICK_DISTANCE = 30;
  const SWIPE_FLICK_SPEED = 0.3; // px per ms
  const SWIPE_AXIS_LOCK = 8;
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
  let sourceLoadToken = 0;
  let pinchStartDistance = 0;
  let pinchStartScale = 1;
  let pinchAnchorLX = 0;
  let pinchAnchorLY = 0;
  let touchMode = null;
  let touchStartX = 0;
  let touchStartY = 0;
  let touchStartTime = 0;
  let swipeAxis = null;
  let swipeSamples = [];
  let touchOnBackdrop = false;
  let lastTapTime = 0;
  let touchLastX = 0;
  let touchLastY = 0;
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

  // Where the image sits with no transform. Its on-screen box can't stand in for this: it
  // lags behind tx, ty and scale while a zoom animates, which made quick zooms drift.
  const baseBox = () => ({
    left: img.offsetLeft,
    top: img.offsetTop,
    width: img.offsetWidth,
    height: img.offsetHeight,
  });

  const constrainTranslation = (nextTx, nextTy) => {
    const base = baseBox();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const nextWidth = base.width * scale;
    const nextHeight = base.height * scale;

    let constrainedTx = nextTx;
    let constrainedTy = nextTy;

    if (nextWidth <= vw) {
      constrainedTx = (vw - nextWidth) / 2 - base.left;
    } else {
      const minTx = vw - base.left - nextWidth;
      const maxTx = -base.left;
      constrainedTx = Math.max(minTx, Math.min(maxTx, constrainedTx));
    }

    if (nextHeight <= vh) {
      constrainedTy = (vh - nextHeight) / 2 - base.top;
    } else {
      const minTy = vh - base.top - nextHeight;
      const maxTy = -base.top;
      constrainedTy = Math.max(minTy, Math.min(maxTy, constrainedTy));
    }

    return { tx: constrainedTx, ty: constrainedTy };
  };

  /** Zooms so that the image point (lx, ly) ends up under the screen point (x, y). */
  const zoomAround = (nextScale, lx, ly, x, y) => {
    scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, nextScale));
    if (scale === MIN_SCALE) {
      tx = 0;
      ty = 0;
    } else {
      const base = baseBox();
      ({ tx, ty } = constrainTranslation(x - lx * scale - base.left, y - ly * scale - base.top));
    }
    applyTransform();
  };

  const zoomTo = (nextScale, centerX, centerY) => {
    const base = baseBox();
    const cx = centerX ?? base.left + tx + (base.width * scale) / 2;
    const cy = centerY ?? base.top + ty + (base.height * scale) / 2;
    zoomAround(nextScale, (cx - base.left - tx) / scale, (cy - base.top - ty) / scale, cx, cy);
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
    width: 48px; height: 96px;
    font-size: 30px; font-weight: 300;
    z-index: 10000;
  `;

  let btnPrev = null;
  let btnNext = null;
  let thumbStrip = null;

  const centerActiveThumb = (behavior) => {
    const thumb = thumbButtons[currentIndex];
    if (!thumb) return;
    thumbStrip.scrollTo({
      left: thumb.offsetLeft - (thumbStrip.clientWidth - thumb.offsetWidth) / 2,
      behavior,
    });
  };

  const updateNavState = () => {
    if (!hasNav) return;

    const atFirst = currentIndex <= 0;
    const atLast = currentIndex >= srcs.length - 1;

    if (btnPrev) {
      btnPrev.disabled = atFirst;
      btnPrev.style.opacity = atFirst ? '0.25' : '1';
      btnPrev.style.cursor = atFirst ? 'default' : 'pointer';
    }

    if (btnNext) {
      btnNext.disabled = atLast;
      btnNext.style.opacity = atLast ? '0.25' : '1';
      btnNext.style.cursor = atLast ? 'default' : 'pointer';
    }

    thumbButtons.forEach((thumbBtn, i) => {
      const isActive = i === currentIndex;
      thumbBtn.style.opacity = isActive ? '1' : '0.45';
      thumbBtn.style.borderColor = isActive ? 'rgba(255,255,255,0.9)' : 'transparent';
      if (isActive) thumbBtn.setAttribute('aria-current', 'true');
      else thumbBtn.removeAttribute('aria-current');
    });
    centerActiveThumb(prefersReducedMotion ? 'auto' : 'smooth');
  };

  // Phones get the medium copies: two more full-size files on every open is a lot of
  // mobile data, and the medium one is enough to show while the original loads.
  const warmNeighbors = (index) => {
    [index - 1, index + 1].forEach((i) => {
      preloadImage(isTouchUI ? mediumSrcs[i] || previewSrcs[i] : srcs[i]);
    });
  };

  // Swaps in a sharper copy of the picture on screen. A browser can paint nothing for a
  // few frames while it decodes a large file, which reads as a flash, so the copy already
  // showing stays behind it as the background.
  const sharpenTo = (src) => {
    img.style.background = `url(${JSON.stringify(img.currentSrc || img.src)}) center / 100% 100% no-repeat`;
    img.decoding = 'async';
    img.src = src;
  };

  const loadImage = ({ index, src, mediumSrc, previewSrc, alt }) => {
    img.alt = alt;
    const thisLoadToken = ++sourceLoadToken;
    const isCurrent = () => thisLoadToken === sourceLoadToken;

    img.style.background = 'none';
    if (previewSrc) {
      // Small enough to decode in the same frame, so a new piece doesn't flash either.
      img.decoding = 'sync';
      img.src = previewSrc;
    }

    if (src === previewSrc) {
      hideLoadingIndicator();
      warmNeighbors(index);
      return;
    }

    showLoadingIndicator();
    let fullShown = false;

    // A sharper stand-in than the grid's preview while the original loads.
    if (mediumSrc && mediumSrc !== previewSrc) {
      const mediumImg = new Image();
      mediumImg.src = mediumSrc;
      mediumImg.decode().then(
        () => {
          if (isCurrent() && !fullShown) sharpenTo(mediumSrc);
        },
        () => {}
      );
    }

    const fullImg = new Image();
    fullImg.src = src;
    // decode() waits for the download too, so the swap has as little left to do as possible.
    // Some browsers refuse to decode very large files ahead of time but still show them, so
    // whether it loaded is what counts.
    fullImg.decode().catch(() => {}).then(() => {
      if (!isCurrent()) return;
      hideLoadingIndicator();
      if (fullImg.naturalWidth) {
        fullShown = true;
        sharpenTo(src);
      }
      warmNeighbors(index);
    });
  };

  const loadFinished = (index) =>
    loadImage({
      index,
      src: srcs[index],
      mediumSrc: mediumSrcs[index],
      previewSrc: previewSrcs[index] || srcs[index],
      alt: alts[index] || `Image ${index + 1} of ${srcs.length}`,
    });

  const setImageSourceForIndex = (index) => {
    // Re-rendering the panels removes whatever button had focus, so hand it to Close.
    const hadFocus = [caption, prepPanel].some((panel) => panel?.contains(document.activeElement));
    currentStage = 0;
    renderCaption(index);
    renderPrep(index);
    layout();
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
      loadImage({ index: currentIndex, src: item.src, previewSrc: item.previewSrc, alt: item.alt });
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
    btnPrev = plainButton(document.createElement('button'), navBtnStyle + 'left: 8px;');
    btnPrev.textContent = '‹';
    btnPrev.setAttribute('aria-label', 'Previous image');
    btnPrev.addEventListener('click', (e) => {
      e.stopPropagation();
      navigate(-1);
    });

    btnNext = plainButton(document.createElement('button'), navBtnStyle + 'right: 8px;');
    btnNext.textContent = '›';
    btnNext.setAttribute('aria-label', 'Next image');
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
      gap: 6px;
      max-width: min(86vw, 720px);
      padding: 2px;
      overflow-x: auto;
      overflow-y: hidden;
      z-index: 10000;
      scrollbar-width: thin;
      touch-action: pan-x;
      overscroll-behavior: contain;
    `;

    srcs.forEach((src, i) => {
      const thumbBtn = document.createElement('button');
      thumbBtn.type = 'button';
      thumbBtn.style.cssText = `
        width: 40px; height: 40px;
        border: 1px solid transparent;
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
    clearSwipe();
    img.style.transition = 'none';
    const midpoint = midpointBetweenTouches(touchA, touchB);
    const base = baseBox();
    pinchStartDistance = distanceBetweenTouches(touchA, touchB);
    pinchStartScale = scale;
    pinchAnchorLX = (midpoint.x - base.left - tx) / scale;
    pinchAnchorLY = (midpoint.y - base.top - ty) / scale;
  };

  /** Drops a half-made swipe at once, for when a second finger turns it into a pinch. */
  const clearSwipe = () => {
    if (swipeAxis === 'x') resetViewState();
    if (swipeAxis === 'y') {
      modal.style.transition = 'none';
      modal.style.transform = '';
      modal.style.opacity = '';
      topFade.style.opacity = '0';
    }
    swipeAxis = null;
  };

  const resetSwipeVisual = () => {
    if (swipeResetTimer !== null) {
      window.clearTimeout(swipeResetTimer);
      swipeResetTimer = null;
    }
    modal.style.transition = SWIPE_RESET_TRANSITION;
    modal.style.transform = '';
    modal.style.opacity = '';
    topFade.style.opacity = '0';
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
    topFade.style.opacity = String(Math.min(0.98, easedProgress * 0.94));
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
      // Phase 2: short flick downward while invisible.
      modal.style.transition = `transform ${SWIPE_CLOSE_PHASE2_MS}ms cubic-bezier(0.2, 0.82, 0.35, 1)`;
      modal.style.transform = `translateY(${flickY}px)`;

      closeTimer = window.setTimeout(close, SWIPE_CLOSE_PHASE2_MS);
    }, SWIPE_CLOSE_PHASE1_MS);
  };

  const movePan = (clientX, clientY) => {
    if (!dragging) return;
    const dx = clientX - dragStartX;
    const dy = clientY - dragStartY;
    if (Math.abs(dx) > 2 || Math.abs(dy) > 2) didDrag = true;

    ({ tx, ty } = constrainTranslation(txAtDrag + dx, tyAtDrag + dy));
    applyTransform();
  };

  const stopDrag = () => {
    if (!dragging) return;
    dragging = false;
    img.style.transition = ZOOM_TRANSITION;
    setCursor();
  };

  const flushWheelPan = () => {
    wheelRaf = null;
    if (wheelDX === 0 && wheelDY === 0) return;

    ({ tx, ty } = constrainTranslation(tx - wheelDX, ty - wheelDY));
    wheelDX = 0;
    wheelDY = 0;
    applyTransform();
  };

  // The 0.15s ease that makes button zooming feel smooth reads as lag during a
  // continuous gesture, so drop it for the duration and restore once idle.
  const suspendTransitionWhileWheeling = () => {
    img.style.transition = 'none';
    if (wheelEndTimer !== null) window.clearTimeout(wheelEndTimer);
    wheelEndTimer = window.setTimeout(() => {
      wheelEndTimer = null;
      if (!dragging) img.style.transition = ZOOM_TRANSITION;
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
  // Set by a drag so the click that ends it is ignored; every new press starts clean.
  dialog.addEventListener('pointerdown', () => {
    didDrag = false;
  }, true);
  // On the whole dialog, not just the image area: a pinch over the caption, toolbar or
  // thumbnails would otherwise zoom the page underneath.
  dialog.addEventListener('wheel', onWheel, { passive: false });

  // Safari reports trackpad pinches as gesture events rather than ctrl + wheel.
  let gestureStartScale = 1;
  const onGestureStart = (e) => {
    e.preventDefault();
    gestureStartScale = scale;
    suspendTransitionWhileWheeling();
  };
  const onGestureChange = (e) => {
    e.preventDefault();
    suspendTransitionWhileWheeling();
    zoomTo(gestureStartScale * e.scale, e.clientX, e.clientY);
  };
  dialog.addEventListener('gesturestart', onGestureStart);
  dialog.addEventListener('gesturechange', onGestureChange);
  dialog.addEventListener('gestureend', (e) => e.preventDefault());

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
  document.addEventListener('keydown', onKeyDown, { signal });

  const close = () => {
    listeners.abort();
    window.cancelAnimationFrame(wheelRaf);
    [wheelEndTimer, swipeResetTimer, closeTimer].forEach((timer) => window.clearTimeout(timer));
    hideLoadingIndicator();
    spinAnimation?.cancel();

    dialog.remove();
    document.body.style.overflow = '';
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
    if (didDrag) return;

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
  window.addEventListener('mousemove', onMouseMove, { signal });
  window.addEventListener('mouseup', stopDrag, { signal });
  window.addEventListener('mouseleave', stopDrag, { signal });

  const onTouchStart = (e) => {
    // Already flying out.
    if (closeTimer !== null) return;

    if (e.touches.length === 2) {
      e.preventDefault();
      touchMode = 'pinch';
      dragging = false;
      beginPinch(e.touches[0], e.touches[1]);
      return;
    }

    if (e.touches.length !== 1) return;
    // Also stops the click that would follow, so onTouchEnd handles taps itself.
    e.preventDefault();

    const touch = e.touches[0];
    touchOnBackdrop = e.target === modal;
    touchStartX = touch.clientX;
    touchStartY = touch.clientY;
    touchLastX = touch.clientX;
    touchLastY = touch.clientY;
    touchStartTime = Date.now();
    swipeAxis = null;
    swipeSamples = [];

    if (scale > MIN_SCALE + EPSILON) {
      touchMode = 'pan';
      startPan(touch.clientX, touch.clientY);
      return;
    }

    touchMode = 'swipe';
  };

  const canNavigate = (delta) => hasNav && clampIndex(currentIndex + delta) !== currentIndex;

  const moveSwipe = (dx, dy) => {
    if (swipeAxis === null) {
      if (Math.hypot(dx, dy) < SWIPE_AXIS_LOCK) return;
      if (Math.abs(dx) > Math.abs(dy)) swipeAxis = hasNav ? 'x' : 'none';
      else swipeAxis = dy > 0 ? 'y' : 'none';
      if (swipeAxis === 'x') img.style.transition = 'none';
      if (swipeAxis === 'y') modal.style.transition = 'none';
    }

    if (swipeAxis === 'x') {
      // Past the first or last image it only gives a little.
      tx = canNavigate(dx < 0 ? 1 : -1) ? dx : dx * 0.25;
      applyTransform();
    } else if (swipeAxis === 'y') {
      setSwipeVisual(Math.min(SWIPE_CLAMP_DISTANCE, Math.max(0, dy)) / SWIPE_CLAMP_DISTANCE);
    }
  };

  /** Finger speed over the last moments before release, in px per ms. */
  const releaseSpeed = (axis) => {
    const recent = swipeSamples.filter((sample) => Date.now() - sample.time < 100);
    if (recent.length < 2) return 0;
    const first = recent[0];
    const last = recent[recent.length - 1];
    return (last[axis] - first[axis]) / Math.max(1, last.time - first.time);
  };

  const passes = (distance, speed, limit) =>
    distance > limit || (distance > SWIPE_FLICK_DISTANCE && speed > SWIPE_FLICK_SPEED);

  /** Changes image with the next one sliding in from the side it was pulled from. */
  const swipeTo = (delta) => {
    img.style.transition = 'none';
    navigate(delta);
    if (!prefersReducedMotion) {
      img.animate(
        [
          { transform: `translateX(${delta * 80}px)`, opacity: 0.3 },
          { transform: 'translateX(0)', opacity: 1 },
        ],
        { duration: 180, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' }
      );
    }
  };

  const onTouchMove = (e) => {
    // Touches that began on the thumbnails or prep work scroll those instead.
    if (touchMode === null) return;

    if (touchMode === 'pinch' && e.touches.length === 2) {
      e.preventDefault();
      if (pinchStartDistance <= 0) return;

      const [touchA, touchB] = e.touches;
      const midpoint = midpointBetweenTouches(touchA, touchB);
      const spread = distanceBetweenTouches(touchA, touchB) / pinchStartDistance;
      zoomAround(pinchStartScale * spread, pinchAnchorLX, pinchAnchorLY, midpoint.x, midpoint.y);
      return;
    }

    if (e.touches.length !== 1) return;
    e.preventDefault();

    const touch = e.touches[0];
    touchLastX = touch.clientX;
    touchLastY = touch.clientY;
    if (touchMode === 'pan') {
      movePan(touch.clientX, touch.clientY);
      return;
    }

    if (touchMode !== 'swipe') return;
    swipeSamples.push({ time: Date.now(), x: touch.clientX, y: touch.clientY });
    moveSwipe(touch.clientX - touchStartX, touch.clientY - touchStartY);
  };

  const onTouchEnd = (e) => {
    if (touchMode === null) return;

    // One finger of a pinch lifted: the other carries on as a pan.
    if (touchMode === 'pinch' && e.touches.length === 1 && scale > MIN_SCALE + EPSILON) {
      touchMode = 'pan';
      touchStartTime = 0;
      startPan(e.touches[0].clientX, e.touches[0].clientY);
      return;
    }

    const endedMode = touchMode;
    const endedAxis = swipeAxis;
    const dx = touchLastX - touchStartX;
    const dy = touchLastY - touchStartY;
    touchMode = null;
    swipeAxis = null;
    pinchStartDistance = 0;
    stopDrag();
    img.style.transition = ZOOM_TRANSITION;

    if (endedMode === 'swipe' && endedAxis === 'y') {
      if (passes(dy, releaseSpeed('y'), SWIPE_CLOSE_DISTANCE)) runSwipeCloseFlick();
      else resetSwipeVisual();
      return;
    }

    if (endedMode === 'swipe' && endedAxis === 'x') {
      const delta = dx < 0 ? 1 : -1;
      if (canNavigate(delta) && passes(Math.abs(dx), -delta * releaseSpeed('x'), SWIPE_NAV_DISTANCE)) {
        swipeTo(delta);
        img.style.transition = ZOOM_TRANSITION;
      } else {
        resetViewState();
      }
      return;
    }

    if (endedMode === 'pinch') return;

    // Zoomed in, a touch starts a pan, so taps are checked there too: a second double tap zooms back out.
    const now = Date.now();
    if (Math.hypot(dx, dy) >= 12 || now - touchStartTime >= 280) return;

    if (touchOnBackdrop) {
      close();
      return;
    }

    const isDoubleTap =
      now - lastTapTime < 320 &&
      Math.abs(lastTapX - touchStartX) < 24 &&
      Math.abs(lastTapY - touchStartY) < 24;
    if (isDoubleTap) {
      if (scale <= MIN_SCALE + EPSILON) zoomTo(CLICK_SCALE, touchStartX, touchStartY);
      else zoomTo(MIN_SCALE);
      lastTapTime = 0;
    } else {
      lastTapTime = now;
      lastTapX = touchStartX;
      lastTapY = touchStartY;
    }
  };

  const onTouchCancel = () => {
    if (touchMode === null) return;
    const wasSwipe = touchMode === 'swipe';
    touchMode = null;
    swipeAxis = null;
    pinchStartDistance = 0;
    stopDrag();
    img.style.transition = ZOOM_TRANSITION;
    if (wasSwipe) {
      resetSwipeVisual();
      resetViewState();
    }
  };

  // On the whole backdrop, so a pinch works with a finger off the image.
  modal.addEventListener('touchstart', onTouchStart, { passive: false });
  window.addEventListener('touchmove', onTouchMove, { passive: false, signal });
  window.addEventListener('touchend', onTouchEnd, { signal });
  window.addEventListener('touchcancel', onTouchCancel, { signal });

  modal.addEventListener('click', (e) => {
    if (didDrag) return;
    if (e.target === modal) close();
  });

  modal.appendChild(img);
  modal.appendChild(topFade);
  setCurrentIndex(currentIndex);

  if (hasNav) {
    dialog.append(btnPrev, btnNext, thumbStrip);
  }
  dialog.append(toolbar);
  if (info) dialog.append(info);
  if (prepPanel) dialog.append(stageStatus);
  window.addEventListener('resize', layout, { signal });
  dialog.append(loadingIndicator, modal);

  document.body.appendChild(dialog);
  // inert keeps Tab and screen readers inside the viewer, which aria-modal alone doesn't.
  for (const el of document.body.children) {
    if (el === dialog || el.inert) continue;
    el.inert = true;
    inertedSiblings.push(el);
  }
  btnClose.focus({ preventScroll: true });
  layout();
  // The strip had no size to scroll within until now.
  centerActiveThumb('auto');
};

// Originals run to many MB, so only a mouse that settles on an image fetches one ahead.
// On touch nothing does: a finger on an image is usually scrolling the page.
const HOVER_PRELOAD_DELAY_MS = 200;
let hovered = null;
let hoverTimer = null;
document.addEventListener('pointerover', (e) => {
  if (e.pointerType !== 'mouse') return;
  const el = e.target.closest?.('img.zoomable, [data-carousel-src]') ?? null;
  if (el === hovered) return;
  hovered = el;
  window.clearTimeout(hoverTimer);
  if (!el) return;
  hoverTimer = window.setTimeout(() => {
    preloadImage(el.dataset.zoomSrc || el.dataset.carouselSrc);
  }, HOVER_PRELOAD_DELAY_MS);
});

// Art grid images, until the grid's own script is running and opens the full set instead.
document.addEventListener('click', (e) => {
  const el = e.target.closest('img.zoomable');
  if (!el) return;
  window.openImageZoom({
    srcs: [el.dataset.zoomSrc],
    previewSrcs: [el.currentSrc || el.src],
    alts: [el.alt],
  });
});
