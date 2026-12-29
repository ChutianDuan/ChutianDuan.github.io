(() => {
  const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
  let stopPlayback = () => {};

  function initializeSwitch(root) {
    const buttons = root.querySelectorAll('[data-choice]');
    const select = root.querySelector('[data-select]');
    const panels = root.querySelectorAll('[data-view]');
    const marks = root.querySelectorAll('[data-mark]');
    const show = key => {
      if (panels.length) stopPlayback();
      buttons.forEach(button => button.setAttribute('aria-pressed', String(button.dataset.choice === key)));
      panels.forEach(panel => { panel.hidden = panel.dataset.view !== key; });
      marks.forEach(row => row.classList.toggle('is-selected', row.dataset.mark === key));
    };
    if (select) {
      select.hidden = false;
      select.addEventListener('change', () => show(select.value));
      show(select.value);
    } else if (buttons.length) {
      buttons.forEach(button => button.addEventListener('click', () => show(button.dataset.choice)));
      root.querySelector('.choices').hidden = false;
      show(buttons[0].dataset.choice);
    }
  }

  // These are ordered decisions and recorded events. The playback interval is for reading only.
  function initializeSteps(root) {
    const controls = root.querySelector('.step-controls');
    const steps = [...root.querySelectorAll('[data-step]')];
    const last = Math.max(...steps.map(node => Number(node.dataset.step)));
    const play = controls.querySelector('[data-run]');
    const previous = controls.querySelector('[data-prev]');
    const next = controls.querySelector('[data-next]');
    const position = controls.querySelector('[data-position]');
    let timer;
    let current = 0;
    const pause = () => {
      clearInterval(timer);
      timer = null;
      play.textContent = current === last ? '重播' : '播放';
    };
    const display = index => {
      current = Math.min(last, Math.max(0, index));
      steps.forEach(node => {
        const active = Number(node.dataset.step) === current;
        node.classList.toggle('is-current', active);
        if (node.matches('.step-details li')) node.hidden = !active;
        if (node.matches('li')) {
          if (active) node.setAttribute('aria-current', 'step');
          else node.removeAttribute('aria-current');
        }
      });
      previous.disabled = current === 0;
      next.disabled = current === last;
      position.textContent = (current + 1) + ' / ' + (last + 1);
      if (current === last || !timer) pause();
    };
    const go = index => {
      pause();
      display(index);
    };
    root.addEventListener('click', event => {
      const node = event.target.closest('[data-step]');
      if (node && !window.getSelection()?.toString()) go(Number(node.dataset.step));
    });
    play.addEventListener('click', () => {
      if (timer) return pause();
      stopPlayback();
      if (current === last) display(0);
      stopPlayback = pause;
      play.textContent = '暂停';
      timer = setInterval(() => display(current + 1), 2700);
    });
    previous.addEventListener('click', () => go(current - 1));
    next.addEventListener('click', () => go(current + 1));
    controls.querySelector('[data-reset]').addEventListener('click', () => go(0));
    controls.addEventListener('keydown', event => {
      const target = { ArrowLeft: current - 1, ArrowRight: current + 1, Home: 0, End: last }[event.key];
      if (target == null) return;
      event.preventDefault();
      go(target);
      if (event.target.disabled) play.focus({ preventScroll: true });
    });
    display(0);
    controls.hidden = false;
    if ('IntersectionObserver' in window) {
      new IntersectionObserver(([entry]) => {
        if (!entry.isIntersecting && timer) pause();
      }).observe(root);
    }
  }

  function initializePlot(root) {
    const field = root.querySelector('.plot-field');
    const line = root.querySelector('.plot-line');
    const cursor = root.querySelector('.plot-cursor');
    const range = root.querySelector('input');
    const axis = root.querySelector('[data-coordinate]');
    const value = root.querySelector('[data-value]');
    const samples = JSON.parse(root.dataset.samples);
    const stride = Number(root.dataset.stride);
    const render = () => {
      const index = range.valueAsNumber;
      const point = line.points.getItem(index);
      const bounds = line.ownerSVGElement.viewBox.baseVal;
      cursor.style.left = 100 * point.x / bounds.width + '%';
      cursor.firstElementChild.style.top = 100 * point.y / bounds.height + '%';
      axis.textContent = root.dataset.axis + ' ' + ((index + 1) * stride).toLocaleString('en-US');
      value.textContent = samples[index];
      range.setAttribute('aria-valuetext', axis.textContent + '，' + samples[index]);
    };
    const locate = event => {
      const rect = field.getBoundingClientRect();
      const step = (event.clientX - rect.left) / rect.width * Number(root.dataset.end);
      range.valueAsNumber = Math.round(step / stride) - 1;
      render();
    };
    field.addEventListener('pointermove', event => {
      if (event.pointerType === 'mouse' || event.buttons) locate(event);
    });
    field.addEventListener('pointerdown', locate);
    range.addEventListener('input', render);
    range.hidden = false;
    render();
  }

  function initializeChapters(nav) {
    const links = [...nav.querySelectorAll('a')];
    const sections = links.map(link => document.getElementById(link.hash.slice(1)));
    let last;
    let pending = false;
    const sync = () => {
      pending = false;
      const limit = parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) + nav.offsetHeight + 2;
      let active = 0;
      sections.forEach((section, index) => {
        if (section.getBoundingClientRect().top <= limit) active = index;
      });
      if (window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 2) active = links.length - 1;
      const current = links[active];
      if (current === last) return;
      last = current;
      links.forEach(link => link.removeAttribute('aria-current'));
      current.setAttribute('aria-current', 'location');
      if (nav.scrollWidth > nav.clientWidth) {
        const left = current.getBoundingClientRect().left - nav.getBoundingClientRect().left;
        if (left < 0 || left + current.offsetWidth > nav.clientWidth) {
          nav.scrollTo({ left: nav.scrollLeft + left - (nav.clientWidth - current.offsetWidth) / 2,
            behavior: motion.matches ? 'instant' : 'smooth' });
        }
      }
    };
    const schedule = () => {
      if (!pending) requestAnimationFrame(sync);
      pending = true;
    };
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    window.addEventListener('pageshow', schedule);
    sync();
  }

  function initializeZoom(dialog) {
    if (!dialog.showModal) return;
    // Keep the viewer outside NexT's article image and keyboard handlers.
    document.body.append(dialog);
    const viewport = dialog.querySelector('.image-viewport');
    const resize = dialog.querySelector('[data-resize]');
    const zoomIn = dialog.querySelector('[data-in]');
    const zoomOut = dialog.querySelector('[data-out]');
    const title = dialog.querySelector('p');
    const image = new Image();
    viewport.append(image);
    let origin;
    let scale = 0;
    let width;
    let height;
    // Keep the point the reader clicked in view, even on a narrow screen.
    function setSize(factor, event) {
      const fit = Math.min(1, viewport.clientWidth / width, viewport.clientHeight / height);
      const before = image.getBoundingClientRect();
      const centerX = (viewport.scrollLeft + viewport.clientWidth / 2) / before.width;
      const centerY = (viewport.scrollTop + viewport.clientHeight / 2) / before.height;
      const x = event ? (event.clientX - before.left) / before.width : before.width > viewport.clientWidth ? centerX : .5;
      const y = event ? (event.clientY - before.top) / before.height : before.height > viewport.clientHeight ? centerY : .5;
      scale = Math.min(1, Math.max(fit, factor));
      image.style.width = Math.round(width * scale) + 'px';
      image.style.cursor = scale === 1 ? 'zoom-out' : 'zoom-in';
      viewport.scrollLeft = x * image.offsetWidth - viewport.clientWidth / 2;
      viewport.scrollTop = y * image.offsetHeight - viewport.clientHeight / 2;
      zoomIn.disabled = scale === 1;
      zoomOut.disabled = scale === fit;
      resize.disabled = fit === 1;
      resize.textContent = scale > fit ? '适应窗口' : '原始尺寸';
    }
    document.querySelectorAll('a[data-zoom]').forEach(link => {
      link.addEventListener('click', event => {
        if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
        event.preventDefault();
        stopPlayback();
        origin = link;
        const preview = link.querySelector('img');
        image.alt = link.dataset.caption || preview.alt;
        title.textContent = image.alt;
        image.style.width = '100%';
        zoomIn.disabled = zoomOut.disabled = resize.disabled = true;
        dialog.showModal();
        dialog.querySelector('[data-close]').focus({ preventScroll: true });
        const full = new Image();
        full.onload = () => {
          if (origin !== link) return;
          image.src = full.src;
          width = full.naturalWidth;
          height = full.naturalHeight;
          image.style.aspectRatio = width + ' / ' + height;
          setSize(0);
        };
        full.onerror = () => {
          if (origin === link) title.textContent = '原图加载失败，请关闭后重试。';
        };
        if (preview && preview.currentSrc !== link.href) {
          image.src = preview.currentSrc;
          image.style.width = Math.min(viewport.clientWidth, viewport.clientHeight * preview.width / preview.height) + 'px';
        }
        if (!preview || preview.currentSrc === link.href) image.src = link.href;
        full.src = link.href;
      });
    });
    dialog.querySelector('[data-close]').addEventListener('click', () => dialog.close());
    dialog.addEventListener('click', event => {
      if (event.target === dialog) dialog.close();
    });
    dialog.addEventListener('close', () => {
      image.removeAttribute('src');
      image.removeAttribute('style');
      origin?.focus({ preventScroll: true });
      origin = null;
      scale = 0;
    });
    zoomIn.addEventListener('click', () => setSize(scale * 2));
    zoomOut.addEventListener('click', () => setSize(scale / 2));
    resize.addEventListener('click', () => setSize(zoomOut.disabled ? 1 : 0));
    image.addEventListener('click', event => {
      if (scale) setSize(scale === 1 ? 0 : Math.max(.5, scale * 2), event);
    });
    window.addEventListener('resize', () => {
      if (dialog.open && scale) setSize(zoomOut.disabled ? 0 : scale);
    });
    window.addEventListener('keydown', event => {
      if (dialog.open && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        event.stopPropagation();
      }
    }, true);
  }

  document.querySelectorAll('[data-switch]').forEach(initializeSwitch);
  document.querySelectorAll('[data-steps]').forEach(initializeSteps);
  document.querySelectorAll('[data-plot]').forEach(initializePlot);
  document.querySelectorAll('.case-nav').forEach(initializeChapters);
  document.querySelectorAll('.image-dialog').forEach(initializeZoom);
  window.addEventListener('pagehide', () => stopPlayback());
  document.addEventListener('visibilitychange', () => { if (document.hidden) stopPlayback(); });
  motion.addEventListener('change', () => stopPlayback());
})();
