// Arclane shell: the shared nav. Sliding underline, scroll state and the
// phone menu. Presentation only.
(function () {
  var header = document.querySelector('.a-header');
  var nav = document.getElementById('aNav');
  if (!header || !nav) return;

  // ---- sliding underline: rests on the current page, glides to the link
  // under the pointer or keyboard focus, and returns when it leaves ----
  var links = Array.prototype.slice.call(nav.querySelectorAll('a'));
  var current = nav.querySelector('a[aria-current="page"]');
  var ind = document.createElement('span');
  ind.className = 'a-ind';
  ind.setAttribute('aria-hidden', 'true');
  nav.appendChild(ind);
  nav.classList.add('has-ind');

  function place(a, instant) {
    if (!a || getComputedStyle(ind).display === 'none') { ind.classList.remove('on'); return; }
    var pad = parseFloat(getComputedStyle(a).paddingLeft) || 0;
    if (instant) ind.style.transition = 'none';
    ind.style.width = (a.offsetWidth - 2 * pad) + 'px';
    ind.style.transform = 'translateX(' + (a.offsetLeft + pad) + 'px)';
    ind.classList.add('on');
    if (instant) { void ind.offsetWidth; ind.style.transition = ''; }
  }
  links.forEach(function (a) {
    a.addEventListener('mouseenter', function () { place(a); });
    a.addEventListener('focus', function () { place(a); });
  });
  nav.addEventListener('mouseleave', function () { place(current); });
  nav.addEventListener('focusout', function (e) { if (!nav.contains(e.relatedTarget)) place(current); });
  place(current, true);
  window.addEventListener('resize', function () { place(current, true); });
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(function () { place(current, true); });

  // ---- scroll state: the header frosts once the page moves under it ----
  var ticking = false;
  function onScroll() {
    ticking = false;
    header.classList.toggle('is-scrolled', (window.scrollY || document.documentElement.scrollTop) > 4);
  }
  window.addEventListener('scroll', function () {
    if (!ticking) { ticking = true; requestAnimationFrame(onScroll); }
  }, { passive: true });
  onScroll();

  // ---- phone menu ----
  var btn = header.querySelector('.a-menu');
  if (!btn) return;
  function set(open) {
    nav.classList.toggle('open', open);
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
  }
  btn.addEventListener('click', function () { set(!nav.classList.contains('open')); });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && nav.classList.contains('open')) { set(false); btn.focus(); }
  });
  document.addEventListener('click', function (e) {
    if (nav.classList.contains('open') && !nav.contains(e.target) && !btn.contains(e.target)) set(false);
  });
  window.addEventListener('resize', function () { if (nav.classList.contains('open') && innerWidth > 1023) set(false); });
})();
