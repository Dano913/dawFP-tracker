// dawFP-tracker · effects.js
// Mejoras de "scroll suave" sin dependencias:
//   1. Revelados al hacer scroll (IntersectionObserver).
//   2. Scroll con inercia en escritorio (rueda + rAF), con salvaguardas.
// Se desactiva solo (no-op) con prefers-reduced-motion, en táctil o en móvil.
(() => {
  "use strict";

  const docEl = document.documentElement;
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const finePointer = window.matchMedia("(pointer: fine)").matches;
  const hasRAF = "requestAnimationFrame" in window;
  const hasIO = "IntersectionObserver" in window;

  docEl.classList.add("fx");

  const isMobile = () => window.innerWidth <= 900;
  const hasOpenModal = () => !!document.querySelector(".modal-backdrop:not(.hidden)");
  const revealEls = () => document.querySelectorAll(".reveal:not(.in)");

  // --- 1. Revelado al hacer scroll -------------------------------------
  let io = null;
  if (hasIO && !reduce) {
    io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            entry.target.classList.add("in");
            io.unobserve(entry.target);
          }
        }
      },
      { rootMargin: "0px 0px -8% 0px", threshold: 0.06 }
    );
    revealEls().forEach((el) => io.observe(el));

    // Red de seguridad: nada debe quedarse oculto si el observer falla.
    setTimeout(() => {
      revealEls().forEach((el) => el.classList.add("in"));
    }, 1800);
  } else {
    revealEls().forEach((el) => el.classList.add("in"));
  }

  // --- 0. Splash de arranque (solo icono, sin texto) ---------------------
  const splash = document.getElementById("app-splash");
  if (splash) {
    const hideSplash = () => {
      if (splash.classList.contains("hide")) return;
      splash.classList.add("hide");
      setTimeout(() => splash.remove(), 400);
    };
    if (document.readyState === "complete") hideSplash();
    else window.addEventListener("load", hideSplash, { once: true });
    setTimeout(hideSplash, 3000); // red de seguridad
  }

  // --- 2. Scroll con inercia (solo escritorio con puntero fino) ----------
  if (reduce || !finePointer || !hasRAF) return;

  let target = window.scrollY;
  let current = window.scrollY;
  let lastKnown = window.scrollY;
  let rafId = null;

  const clampY = (v) =>
    Math.max(0, Math.min(v, document.documentElement.scrollHeight - window.innerHeight));

  function loop() {
    current += (target - current) * 0.12;
    if (Math.abs(target - current) < 0.5) current = target;
    lastKnown = current;
    window.scrollTo(0, current);
    if (current === target) {
      rafId = null;
      return;
    }
    rafId = requestAnimationFrame(loop);
  }

  // Devuelve true si el evento proviene de un contenedor con scroll propio
  // (listas, modales, strips horizontales...) que debe conservar su scroll nativo.
  function inScrollableContainer(start) {
    let node = start;
    while (node && node !== document.body && node !== document.documentElement) {
      const cs = window.getComputedStyle(node);
      const oy = cs.overflowY;
      const ox = cs.overflowX;
      if (oy === "auto" || oy === "scroll" || ox === "auto" || ox === "scroll") {
        if (node.scrollHeight > node.clientHeight + 1 || node.scrollWidth > node.clientWidth + 1) {
          return true;
        }
      }
      node = node.parentElement;
    }
    return false;
  }

  window.addEventListener(
    "wheel",
    (e) => {
      if (reduce || !finePointer || isMobile()) return;
      if (e.ctrlKey || e.metaKey) return; // zoom / gestos de sistema
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) return; // intención horizontal
      if (hasOpenModal()) return;
      if (inScrollableContainer(e.target)) return;
      e.preventDefault();
      target = clampY(target + e.deltaY);
      if (rafId == null) rafId = requestAnimationFrame(loop);
    },
    { passive: false }
  );

  // Re-sincroniza si el scroll cambia por fuera de la animación
  // (cambio de vista, teclado, barra de desplazamiento, anclas...).
  window.addEventListener(
    "scroll",
    () => {
      const y = window.scrollY;
      if (Math.abs(y - lastKnown) > 2) {
        target = current = lastKnown = y;
        if (rafId != null) {
          cancelAnimationFrame(rafId);
          rafId = null;
        }
      }
    },
    { passive: true }
  );
})();
