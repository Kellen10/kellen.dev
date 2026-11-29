/*
 * TiltBook — a 3D book that tilts toward the cursor. Vanilla port of the React
 * TiltBook component (kellen-dev-v2/elements/visuals/TiltBook.tsx).
 *
 * Tilt behaviour is lifted from FlippableTiltCard: listen on the element, map the
 * cursor position inside its bounding box to a rotation, drop the transition while
 * tracking, then put it back for the ease-out on the way home. The rotation is
 * applied to a preserve-3d box with six faces, resting at an angle where the
 * spine is visible.
 *
 * FlippableTiltCard is from nextjs-css-agent-components,
 * MIT © 2024 Internet Development Studio Company.
 * https://github.com/internet-development/nextjs-css-agent-components
 */
(function () {
  'use strict';

  var DEFAULTS = { tilt: 20, restingRotateX: 4, restingRotateY: 18, scale: 1.06 };

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function fallbackCover(book) {
    var box = el('div', 'tb-fallback');
    box.appendChild(el('span', 'tb-fallback-title', book.title));
    box.appendChild(el('span', 'tb-fallback-author', book.author));
    return box;
  }

  // Returns the 3D book (the .tb-spacing wrapper) for one book record.
  function createTiltBook(book, options) {
    var o = {};
    for (var k in DEFAULTS) o[k] = options && options[k] != null ? options[k] : DEFAULTS[k];

    var spacing = el('div', 'tb-spacing');
    var scene = el('div', 'tb-scene');
    var bookEl = el('div', 'tb-book');

    var front = el('div', 'tb-front');
    var img = el('img', 'tb-cover');
    img.alt = book.title + ' by ' + book.author;
    img.decoding = 'async';
    img.loading = 'lazy';
    var failed = false;
    function fail() {
      if (failed) return;
      failed = true;
      front.replaceChildren(fallbackCover(book));
    }
    img.addEventListener('load', function () { img.setAttribute('data-loaded', 'true'); });
    img.addEventListener('error', fail);
    front.appendChild(img);
    img.src = book.cover;
    // A cached cover can finish loading before the listener fires.
    if (img.complete) {
      if (img.naturalWidth === 0) fail();
      else img.setAttribute('data-loaded', 'true');
    }

    var spine = el('div', 'tb-spine');
    var spineText = el('span', 'tb-spine-text', book.title);
    spineText.appendChild(el('span', 'tb-spine-author', book.author));
    spine.appendChild(spineText);

    bookEl.appendChild(front);
    bookEl.appendChild(spine);
    bookEl.appendChild(el('div', 'tb-back'));
    bookEl.appendChild(el('div', 'tb-fore'));
    bookEl.appendChild(el('div', 'tb-head'));
    bookEl.appendChild(el('div', 'tb-tail'));

    scene.appendChild(bookEl);
    spacing.appendChild(scene);
    spacing.appendChild(el('div', 'tb-shadow'));

    var rest = 'perspective(2000px) rotateX(' + o.restingRotateX + 'deg) rotateY(' + o.restingRotateY + 'deg) scale(1)';
    scene.style.transform = rest;

    var reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)');
    if (!(reduced && reduced.matches)) {
      scene.addEventListener('mousemove', function (e) {
        var r = scene.getBoundingClientRect();
        var cx = r.width / 2, cy = r.height / 2;
        var rx = o.restingRotateX + ((e.clientY - r.top - cy) / cy) * -o.tilt;
        var ry = o.restingRotateY + ((e.clientX - r.left - cx) / cx) * o.tilt;
        scene.style.transition = 'none';
        scene.style.transform = 'perspective(2000px) rotateX(' + rx + 'deg) rotateY(' + ry + 'deg) scale(' + o.scale + ')';
      });
      scene.addEventListener('mouseleave', function () {
        scene.style.transform = rest;
        scene.style.transition = '400ms ease all';
      });
    }

    return spacing;
  }

  window.createTiltBook = createTiltBook;
})();
