(() => {
  const topics = document.querySelector('.scroll-topics');
  if (topics) {
    const selected = topics.querySelector('[aria-current]');
    function edges() {
      topics.classList.toggle('more-left', topics.scrollLeft > 2);
      topics.classList.toggle('more-right', topics.scrollWidth - topics.scrollLeft > topics.clientWidth + 2);
    }
    function reveal() {
      const box = topics.getBoundingClientRect();
      const active = selected.getBoundingClientRect();
      if (active.right > box.right - 20 || active.left < box.left + 5) {
        topics.scrollLeft += (active.left + active.right - box.left - box.right) / 2;
      }
      edges();
    }
    topics.addEventListener('scroll', edges, { passive:true });
    new ResizeObserver(reveal).observe(topics);
    reveal();
  }
  // The published media hosts are independent of Hugo. Keep the title and
  // original article reachable even if a cover is temporarily unavailable.
  document.querySelectorAll('.cover-img').forEach(img => {
    function showCover() {
      img.hidden = !img.naturalWidth;
      img.classList.toggle('loaded', !img.hidden);
    }
    img.addEventListener('error', showCover, { once:true });
    img.addEventListener('load', showCover, { once:true });
    if (img.complete) showCover();
  });

  const body = document.querySelector('.article-content');
  if (!body) return;
  const progress = document.querySelector('.reading-progress');
  const toc = document.getElementById('TOCView');
  const compact = matchMedia('(max-width: 900px)');
  const links = [...document.querySelectorAll('#TableOfContents a[href^="#"]')];
  const sections = links.map(link => document.getElementById(decodeURIComponent(link.hash.slice(1))));
  let current, frame;

  function update() {
    frame = 0;
    const end = body.getBoundingClientRect().bottom + scrollY - innerHeight;
    const fraction = end > 0 ? Math.min(1, Math.max(0, scrollY / end)) : 1;
    progress.style.transform = 'scaleX(' + fraction + ')';
    if (!toc || !toc.open) return;
    let next;
    for (let i = 0; i < sections.length; i++) {
      const anchor = sections[i];
      if (anchor && anchor.getBoundingClientRect().top <= innerHeight * .28) next = links[i];
    }
    if (current === next) return;
    current?.removeAttribute('aria-current');
    current = next;
    if (!current) return;
    current.setAttribute('aria-current', 'location');
    if (!compact.matches) {
      const rect = current.getBoundingClientRect();
      const panel = toc.getBoundingClientRect();
      if (rect.bottom > panel.bottom || rect.top < panel.top) {
        toc.scrollTop += rect.top - panel.top - panel.height / 3;
      }
    }
  }

  function refresh() {
    if (!frame) frame = requestAnimationFrame(update);
  }
  if (toc) {
    const adapt = () => { toc.open = !compact.matches; };
    adapt();
    compact.addEventListener('change', adapt);
    toc.addEventListener('toggle', refresh);
    toc.addEventListener('click', event => {
      if (compact.matches && event.target.closest('a')) toc.open = false;
    });
  }
  window.addEventListener('scroll', refresh, { passive:true });
  window.addEventListener('resize', refresh);
  const tables = body.querySelectorAll('table');
  function resize() {
    // Horizontal tables also need a keyboard scroll target in WebKit.
    for (const table of tables) {
      if (table.scrollWidth > table.clientWidth) table.tabIndex = 0;
      else table.removeAttribute('tabindex');
    }
    refresh();
  }
  const observer = new ResizeObserver(resize);
  observer.observe(body);
  for (const table of tables) observer.observe(table);
  refresh();

  // Some fenced blocks (for example SRT) have no Chroma highlight wrapper.
  for (const wrapper of body.querySelectorAll('.highlight-wrapper')) {
    const code = wrapper.querySelector('pre code');
    if (!code) continue;
    const tools = document.createElement('div');
    tools.className = 'code-tools';
    const badge = document.createElement('span');
    badge.textContent = code.dataset.lang || 'text';
    const button = document.createElement('button');
    button.type = 'button';
    button.lang = 'zh-CN';
    button.setAttribute('aria-live','polite');
    button.textContent = '复制代码';
    let timer;
    button.addEventListener('click', async () => {
      clearTimeout(timer);
      const range = document.createRange();
      range.selectNodeContents(code);
      function select() {
        const selection = getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
      }
      try {
        await navigator.clipboard.writeText(code.textContent);
        button.textContent = '已复制';
      } catch {
        select();
        if (document.execCommand?.('copy')) {
          getSelection().removeAllRanges();
          button.textContent = '已复制';
        } else {
          button.textContent = '已选中，请手动复制';
        }
      }
      timer = setTimeout(() => { button.textContent = '复制代码'; }, 2200);
    });
    tools.append(badge, button);
    wrapper.prepend(tools);
  }

  const images = body.querySelectorAll('img:not(.nozoom):not(a img)');
  if (images.length && window.mediumZoom) {
    const zoom = mediumZoom(images, { margin:8, background:'rgba(6, 9, 22, .90)', scrollOffset:0 });
    for (const image of images) {
      image.tabIndex = 0;
      image.setAttribute('role', 'button');
      image.setAttribute('aria-label', image.alt || 'Zoom image');
      image.addEventListener('keydown', event => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          zoom.toggle({ target:image });
        }
      });
    }
  }
})();
