/* 更新日志看板（点击顶部版本号或设置页「查看更新日志」打开）：分类筛选 + 关键词搜索 + 云端待升级预览。 */
(() => {
  'use strict';
  const Tk = window.Tk;
  if (!Tk) return;
  const { el, btn } = Tk;
  const SEEN_KEY = 'bam_seen_changelog_ver';

  function currentVersion() {
    try {
      const v = browser.runtime?.getManifest?.()?.version;
      if (v) return String(v).trim();
    } catch (_) {}
    return String(window.BAMChangelogData?.latestVersion || '1.14.0');
  }

  Tk.hasUnreadChangelog = () => {
    try {
      const cur = currentVersion();
      if (!cur) return false;
      return localStorage.getItem(SEEN_KEY) !== cur;
    } catch (_) {
      return false;
    }
  };

  Tk.markChangelogSeen = () => {
    try {
      const cur = currentVersion();
      if (cur) localStorage.setItem(SEEN_KEY, cur);
    } catch (_) {}
    const dot = document.querySelector('#top-version .ver-dot');
    if (dot) dot.remove();
  };

  const CAT_STYLE = {
    perf: { bg: 'var(--accent-soft, #e8f0fe)', fg: 'var(--accent-fg, var(--accent, #1f6feb))' },
    sec: { bg: 'var(--ok-soft, #e6f4ea)', fg: 'var(--ok, #1a7f37)' },
    feat: { bg: 'var(--warn-soft, #fff7e6)', fg: 'var(--warn, #9a5b00)' },
    fix: { bg: 'var(--soft2, #eef1f5)', fg: 'var(--muted, #596273)' }
  };

  Tk.showChangelog = () => {
    Tk.closePopovers?.();
    // Prevent duplicate modal instances
    const existing = document.querySelector('.ask-mask[data-modal="changelog"]');
    if (existing) existing.remove();

    Tk.markChangelogSeen();

    const data = window.BAMChangelogData || { CATEGORIES: [], RELEASES: [] };
    const categories = Array.isArray(data.CATEGORIES) ? data.CATEGORIES : [];
    const catById = new Map(categories.map(c => [c.id, c]));
    const releases = Array.isArray(data.RELEASES) ? data.RELEASES : [];
    const curVer = currentVersion();

    const mask = el('div', 'ask-mask');
    mask.dataset.modal = 'changelog';
    const box = el('div', 'ask-box');
    box.style.maxWidth = '820px';
    box.style.maxHeight = '88dvh';
    box.style.display = 'flex';
    box.style.flexDirection = 'column';
    box.style.gap = '10px';
    box.style.overflow = 'hidden';

    let closed = false;
    const onKey = e => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        close();
      }
    };
    const close = () => {
      if (closed) return;
      closed = true;
      document.removeEventListener('keydown', onKey, true);
      mask.remove();
    };

    // Header
    const head = el('div', 'row');
    head.style.flex = 'none';
    const title = el('h2', '', '更新日志 · 火狐多账户管理');
    title.style.margin = '0';
    title.style.fontSize = '16px';
    const curPill = el('span', 'pill on', '当前 v' + curVer);
    const spacer = el('span', 'grow');
    const closeX = btn('✕', close, 'ghost sm', '关闭');
    closeX.setAttribute('aria-label', '关闭更新日志');
    head.append(title, curPill, spacer, closeX);

    // Optional live cloud update preview card
    const su = Tk.data?.softwareUpdate;
    let updCard = null;
    if (su?.hasUpdate && su?.latest) {
      updCard = el('div', 'card');
      updCard.style.flex = 'none';
      updCard.style.margin = '0';
      updCard.style.borderColor = 'var(--ok-line, rgba(26,127,55,.36))';
      updCard.style.background = 'var(--ok-soft, #e6f4ea)';
      const topRow = el('div', 'row wrap');
      const kind = su.latest.isHotfixPatch ? '云端热修复补丁' : '云端新版本可用';
      const badge = el('span', 'pill on', `🟢 ${kind} v${su.latest.version}`);
      badge.style.fontWeight = '700';
      const noteSpan = el('span', 'small', su.latest.notes || su.latest.filename || '点击前往设置立即无感升级');
      noteSpan.style.margin = '0';
      noteSpan.style.color = 'var(--text)';
      const grow = el('span', 'grow');
      const goBtn = btn('立即前往升级', () => {
        close();
        if (Tk.showTab) Tk.showTab('settings');
        setTimeout(() => document.getElementById('set-about')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60);
      }, 'primary sm');
      topRow.append(badge, noteSpan, grow, goBtn);
      updCard.append(topRow);
    }

    // Filter bar: category pills + keyword search
    const filterBar = el('div', 'row wrap');
    filterBar.style.flex = 'none';
    filterBar.style.gap = '8px';

    let activeCat = 'all';
    const catChips = el('div', 'chips');
    const chipBtns = new Map();
    const filterDefs = [{ id: 'all', icon: '', label: '全部' }, ...categories];
    for (const f of filterDefs) {
      const lbl = f.icon ? `${f.icon} ${f.label}` : f.label;
      const b = btn(lbl, () => {
        activeCat = f.id;
        for (const [id, cb] of chipBtns) cb.classList.toggle('on', id === activeCat);
        draw();
      }, f.id === 'all' ? 'on' : '');
      b.dataset.cat = f.id;
      chipBtns.set(f.id, b);
      catChips.append(b);
    }

    const searchInput = el('input');
    searchInput.type = 'search';
    searchInput.placeholder = '搜索版本号或更新内容…';
    searchInput.setAttribute('aria-label', '搜索更新日志');
    searchInput.style.flex = '1 1 180px';
    searchInput.style.minWidth = '150px';
    searchInput.style.margin = '0';

    filterBar.append(catChips, searchInput);

    // Scrollable release list
    const body = el('div');
    body.className = 'changelog-list';
    body.style.flex = '1 1 auto';
    body.style.minHeight = '180px';
    body.style.overflowY = 'auto';
    body.style.display = 'flex';
    body.style.flexDirection = 'column';
    body.style.gap = '10px';
    body.style.paddingRight = '2px';

    function draw() {
      const kw = searchInput.value.trim().toLowerCase();
      const frag = document.createDocumentFragment();
      let matchReleases = 0;

      for (const rel of releases) {
        const verHit = kw && (`v${rel.version}`.toLowerCase().includes(kw) || String(rel.highlight || '').toLowerCase().includes(kw));
        const items = (rel.items || []).filter(it => {
          if (activeCat !== 'all' && it.cat !== activeCat) return false;
          if (!kw || verHit) return true;
          const catMeta = catById.get(it.cat);
          const hay = `${it.text || ''} ${catMeta?.label || ''}`.toLowerCase();
          return hay.includes(kw);
        });
        if (!items.length) continue;
        matchReleases++;

        const card = el('section', 'card changelog-release');
        card.style.margin = '0';
        card.style.padding = '12px 14px';
        card.dataset.version = rel.version;

        const rHead = el('div', 'row wrap');
        rHead.style.marginBottom = '6px';
        const verEl = el('strong', 'mono', 'v' + rel.version);
        verEl.style.fontSize = '14.5px';
        rHead.append(verEl);

        if (rel.badge) {
          const bTag = el('span', 'pill on', rel.badge);
          bTag.style.fontWeight = '600';
          rHead.append(bTag);
        }
        if (rel.version === curVer) {
          const curTag = el('span', 'btag plat', '当前安装');
          rHead.append(curTag);
        }
        if (rel.date) {
          const dateEl = el('span', 'muted small', rel.date);
          dateEl.style.margin = '0 0 0 auto';
          rHead.append(dateEl);
        }
        card.append(rHead);

        if (rel.highlight) {
          const hl = el('div', 'small muted', rel.highlight);
          hl.style.margin = '0 0 8px';
          hl.style.fontWeight = '500';
          card.append(hl);
        }

        const ul = el('ul');
        ul.style.listStyle = 'none';
        ul.style.margin = '0';
        ul.style.padding = '0';
        ul.style.display = 'flex';
        ul.style.flexDirection = 'column';
        ul.style.gap = '6px';

        for (const it of items) {
          const li = el('li');
          li.style.display = 'flex';
          li.style.alignItems = 'flex-start';
          li.style.gap = '8px';
          li.style.lineHeight = '1.5';

          const catMeta = catById.get(it.cat);
          const st = CAT_STYLE[it.cat] || CAT_STYLE.fix;
          const tag = el('span', 'btag', catMeta ? `${catMeta.icon} ${catMeta.label}` : it.cat);
          tag.style.flex = 'none';
          tag.style.marginTop = '2px';
          tag.style.background = st.bg;
          tag.style.color = st.fg;
          tag.style.fontWeight = '600';

          const txt = el('span', '', it.text);
          txt.style.flex = '1 1 auto';
          txt.style.minWidth = '0';

          li.append(tag, txt);
          ul.append(li);
        }
        card.append(ul);
        frag.append(card);
      }

      if (!matchReleases) {
        const empty = el('p', 'muted', '没有找到匹配的更新记录');
        empty.style.textAlign = 'center';
        empty.style.padding = '24px 0';
        frag.append(empty);
      }
      body.replaceChildren(frag);
    }

    searchInput.oninput = draw;
    draw();

    const foot = el('div', 'ask-row');
    foot.style.flex = 'none';
    foot.append(btn('关闭', close, 'primary'));

    box.append(head);
    if (updCard) box.append(updCard);
    box.append(filterBar, body, foot);
    mask.append(box);
    mask.addEventListener('click', ev => { if (ev.target === mask) close(); });
    document.addEventListener('keydown', onKey, true);
    document.body.append(mask);
  };
})();
