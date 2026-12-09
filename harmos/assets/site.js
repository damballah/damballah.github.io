/* Harmos — site web : en-tête, menu, langue, visionneuse d'images, sommaire des docs */
(() => {
  'use strict';
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));

  // en-tête : un filet apparaît dès qu'on fait défiler
  const top = $('.top');
  const onScroll = () => top && top.classList.toggle('scrolled', scrollY > 8);
  addEventListener('scroll', onScroll, { passive: true }); onScroll();
  // sur fond bleu (héros), l'en-tête passe en clair tant qu'on est dessus
  const dark = $('.hero, .docs-hero');
  if (top && dark && 'IntersectionObserver' in window) {
    new IntersectionObserver(([e]) => top.classList.toggle('on-dark', e.intersectionRatio > 0.12), { threshold: [0, 0.12, 1], rootMargin: '-68px 0px 0px 0px' }).observe(dark);
  }

  // bouton « haut de page »
  const up = $('.to-top');
  if (up) {
    const tog = () => up.classList.toggle('show', scrollY > 600);
    addEventListener('scroll', tog, { passive: true }); tog();
    up.addEventListener('click', (e) => {
      e.preventDefault();
      scrollTo({ top: 0, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
      history.replaceState(null, '', location.pathname + location.search);
    });
  }

  // menu mobile
  const mb = $('.menu-btn'), nav = $('.nav');
  if (mb && nav) {
    mb.onclick = () => { const o = nav.classList.toggle('open'); mb.setAttribute('aria-expanded', o); };
    nav.addEventListener('click', (e) => { if (e.target.closest('a')) { nav.classList.remove('open'); mb.setAttribute('aria-expanded', false); } });
  }

  // langue : même page, même ancre, autre langue (et choix mémorisé)
  const sel = $('#lang');
  if (sel) sel.onchange = () => {
    try { localStorage.setItem('harmos-lang', sel.value); } catch (e) {}
    location.href = '../' + sel.value + '/' + (document.body.dataset.page || '') + location.hash;
  };
  try { localStorage.setItem('harmos-lang', document.documentElement.lang); } catch (e) {}

  // visionneuse d'images
  const lb = $('.lightbox');
  if (lb) {
    const img = $('img', lb), cap = $('p', lb);
    let last = null;
    const open = (src, alt, from) => {
      last = from; img.src = src; img.alt = alt || ''; cap.textContent = alt || '';
      lb.classList.add('open'); lb.setAttribute('aria-hidden', 'false'); $('button', lb).focus();
    };
    const close = () => { lb.classList.remove('open'); lb.setAttribute('aria-hidden', 'true'); if (last) last.focus(); };
    $$('[data-zoom]').forEach((el) => {
      el.tabIndex = 0; el.setAttribute('role', 'button');
      const go = () => open(el.dataset.zoom, el.getAttribute('alt') || el.dataset.alt, el);
      el.addEventListener('click', go);
      el.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } });
    });
    lb.addEventListener('click', (e) => { if (e.target === lb || e.target.closest('button')) close(); });
    addEventListener('keydown', (e) => { if (e.key === 'Escape' && lb.classList.contains('open')) close(); });
  }

  // docs : le sommaire suit la lecture
  const toc = $('.toc');
  if (toc) {
    const links = $$('a', toc), map = new Map(links.map((a) => [a.hash.slice(1), a]));
    const heads = $$('.doc h2[id]');
    const spy = () => {
      let cur = heads[0];
      for (const h of heads) if (h.getBoundingClientRect().top < 140) cur = h;
      links.forEach((a) => a.classList.remove('active'));
      const a = cur && map.get(cur.id);
      if (a) a.classList.add('active');
    };
    addEventListener('scroll', spy, { passive: true }); spy();
    const tt = $('.toc-toggle');
    if (tt) tt.onclick = () => { const o = toc.classList.toggle('open'); tt.setAttribute('aria-expanded', o); };
    toc.addEventListener('click', (e) => { if (e.target.closest('a') && innerWidth < 900) toc.classList.remove('open'); });
  }
})();
