(() => {
  const notice = document.querySelector('.notice');
  let messageTimer;
  function announce(text) {
    clearTimeout(messageTimer);
    notice.textContent = text;
    messageTimer = setTimeout(() => { notice.textContent = ''; }, 2400);
  }

  document.querySelectorAll('[data-open]').forEach(button => {
    const dialog = document.getElementById(button.dataset.open);
    button.addEventListener('click', () => {
      dialog.showModal();
      document.body.classList.add('dialog-open');
    });
    dialog.querySelector('[data-close]').addEventListener('click', () => dialog.close());
    dialog.addEventListener('close', () => document.body.classList.remove('dialog-open'));
    dialog.addEventListener('click', event => {
      if (event.target.closest('a[href^="#"]')) dialog.close();
      if (event.target !== dialog) return;
      const box = dialog.getBoundingClientRect();
      if (event.clientX < box.left || event.clientX > box.right ||
          event.clientY < box.top || event.clientY > box.bottom) dialog.close();
    });
  });

  const shelf = document.getElementById('favorites');
  if (shelf || document.querySelector('[data-game]')) {
    const key = 'chengyu.favorites';
    const rows = [...document.querySelectorAll('[data-saved]')];
    const buttons = document.querySelectorAll('[data-game]');
    const saved = new Set();
    function refresh() {
      for (const b of buttons) {
        const picked = saved.has(b.dataset.game);
        b.setAttribute('aria-pressed', String(picked));
        b.title = (picked ? '取消收藏' : '收藏') + b.dataset.name;
        b.setAttribute('aria-label', b.title);
      }
      for (const row of rows) {
        row.hidden = !saved.has(row.dataset.saved);
        const img = row.querySelector('img');
        if (!row.hidden && !img.hasAttribute('src')) img.src = img.dataset.src;
      }
      if (shelf) {
        const empty = rows.every(row => row.hidden);
        shelf.querySelector('[data-empty]').hidden = !empty;
        document.querySelector('.shelf-trigger i').hidden = empty;
      }
    }
    function read() {
      try {
        const paths = JSON.parse(localStorage.getItem(key) || '[]');
        saved.clear();
        if (Array.isArray(paths)) {
          // A player's page only renders its own button. Keep other games
          // in storage when toggling this one, even without the catalog.
          for (const path of paths) if (typeof path === 'string') saved.add(path);
        }
      } catch { /* blocked or unavailable browser storage */ }
      refresh();
    }
    read();
    window.addEventListener('storage', event => {
      if (event.key === key || event.key === null) read();
    });
    window.addEventListener('pageshow', event => { if (event.persisted) read(); });
    buttons.forEach(b => b.addEventListener('click', () => {
      const id = b.dataset.game;
      if (saved.has(id)) saved.delete(id);
      else saved.add(id);
      refresh();
      if (shelf?.open && b.closest('[hidden]')) shelf.querySelector('[data-close]').focus();
      try {
        localStorage.setItem(key, JSON.stringify([...saved]));
        announce(saved.has(id) ? '已添加到我的收藏' : '已取消收藏');
      } catch { announce('浏览器未开启存储，收藏仅在当前页面有效'); }
    }));
  }

  const player = document.querySelector('[data-player]');
  if (player) {
    const frame = player.querySelector('iframe');
    const url = new URL(frame.dataset.entry, location.href);
    const query = new URLSearchParams(location.search);
    const mode = query.get('mode');
    const room = query.get('room');
    if (url.pathname === '/play/qilu-guandan/' && /^\d{6}$/.test(room)) url.searchParams.set('room', room);
    else if (mode && frame.dataset.modes.split(' ').includes(mode)) url.searchParams.set('mode', mode);
    frame.src = url.href;

    // Keep the frame mounted across fullscreen changes so the round survives.
    function syncFullscreen() {
      player.classList.toggle('expanded', Boolean(document.fullscreenElement || document.webkitFullscreenElement));
    }
    document.addEventListener('fullscreenchange', syncFullscreen);
    document.addEventListener('webkitfullscreenchange', syncFullscreen);
    async function toggleFullscreen() {
      if (document.fullscreenElement) return document.exitFullscreen();
      if (document.webkitFullscreenElement) return document.webkitExitFullscreen();
      if (player.classList.contains('expanded')) {
        player.classList.remove('expanded');
        return;
      }
      try {
        const request = player.requestFullscreen || player.webkitRequestFullscreen;
        if (request) {
          await request.call(player);
          return;
        }
      } catch { /* iOS and embedded browsers may only support filling the page */ }
      player.classList.add('expanded');
    }
    player.querySelectorAll('[data-fullscreen]').forEach(b => b.addEventListener('click', toggleFullscreen));
    window.addEventListener('keydown', e => {
      if (e.key === 'Escape' && !document.fullscreenElement) player.classList.remove('expanded');
    });
  }
})();
