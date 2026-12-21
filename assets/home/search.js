(() => {
  const box = document.querySelector('#search');
  const input = box.querySelector('input');
  const results = box.querySelector('.hits');
  const status = box.querySelector('[role="status"]');
  let pages;

  function update() {
    if (!pages) return;
    const query = input.value.trim().toLowerCase();
    results.replaceChildren();
    box.scrollTop = 0;
    if (!query) {
      status.textContent = '输入文章、游戏或页面名称，也可以搜索正文。';
      return;
    }
    const matches = [];
    const mentions = [];
    for (const page of pages) {
      if (page.title.toLowerCase().includes(query)) matches.push(page);
      else if (page.text.includes(query)) mentions.push(page);
    }
    const list = matches.concat(mentions);
    status.textContent = !list.length ? '没有找到相关内容，换个关键词试试。'
      : list.length > 12 ? '找到 ' + list.length + ' 条结果，显示前 12 条' : '找到 ' + list.length + ' 条结果';
    for (const page of list.slice(0, 12)) {
      const a = document.createElement('a');
      a.href = page.permalink;
      const tag = document.createElement('span');
      tag.textContent = page.label;
      a.append(tag, page.title);
      results.append(a);
    }
  }

  async function openSearch() {
    if (box.open) {
      input.select();
      box.scrollTop = 0;
      return;
    }
    box.showModal();
    input.select();
    box.scrollTop = 0;
    if (pages) return;
    status.textContent = '正在加载搜索索引…';
    try {
      const response = await fetch(box.dataset.index);
      if (!response.ok) throw new Error('Index unavailable');
      const data = await response.json();
      pages = data.filter(p => ['posts','games','about'].includes(p.type)).map(p => {
        let title = p.title;
        let label = '页面';
        if (p.type === 'about') title = '关于我 · ' + box.dataset.owner;
        else if (p.permalink === '/posts/') title = '博客 · ' + p.title;
        else if (p.permalink === '/games/') title = '游戏区 · ' + p.title;
        else label = p.type === 'games' ? '游戏' : '博客';
        const text = [p.title, p.summary, p.content].join(' ').toLowerCase();
        return { title, label, permalink:p.permalink, text };
      });
      update();
    } catch {
      status.textContent = '搜索暂时无法加载，请关闭后重试。';
    }
  }

  input.addEventListener('input', update);
  document.querySelector('.search-open').addEventListener('click', openSearch);
  box.querySelector('button').addEventListener('click', () => box.close());
  box.addEventListener('click', event => {
    if (event.target.closest('a')) box.close();
    if (event.target !== box) return;
    const r = box.getBoundingClientRect();
    if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) box.close();
  });
  document.addEventListener('keydown', event => {
    if (event.isComposing) return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      openSearch();
      return;
    }
    if (!box.open) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      box.close();
      return;
    }
    if (event.target === input && event.key === 'Enter') {
      // Closing the dialog returns focus to the opener before the native key action.
      event.preventDefault();
      results.firstElementChild?.click();
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const items = [input, ...results.querySelectorAll('a')];
      const offset = event.key === 'ArrowDown' ? 1 : -1;
      items[(items.indexOf(document.activeElement) + offset + items.length) % items.length].focus();
    }
  });
})();
