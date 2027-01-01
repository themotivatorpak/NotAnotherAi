/**
 * Not Another Ai — Floating Pill Scroll Navbar
 * Toggles `.is-scrolled` on <header> once vertical scroll passes 18px.
 */
(function () {
  var header = document.querySelector("header");
  if (!header) return;

  var THRESHOLD = 18;
  var ticking = false;

  function updateHeader() {
    var scrolled = (window.scrollY || window.pageYOffset || 0) > THRESHOLD;
    header.classList.toggle("is-scrolled", scrolled);
    ticking = false;
  }

  function onScroll() {
    if (!ticking) {
      ticking = true;
      window.requestAnimationFrame(updateHeader);
    }
  }

  updateHeader();
  window.addEventListener("scroll", onScroll, { passive: true });
})();
