(function () {
  'use strict';

  /* ---------- Library: add a book by adding one entry ---------- */
  var BOOKS = [
    {
      title: 'The Singularity Is Near',
      author: 'Ray Kurzweil',
      year: 2005,
      cover: 'images/books/singularity.jpg',
      note: "Written in 2005. I'm reading it partly for fun and partly to find out what happens to me next. I love discussing the singularity, so bring it up at your own risk."
    },
    {
      title: 'Snow Crash',
      author: 'Neal Stephenson',
      year: 1992,
      cover: 'images/books/snow-crash.jpg',
      note: 'The main character is named Hiro Protagonist. He delivers pizza for the Mafia and fights with a katana in the Metaverse. ’Nuff said.'
    }
  ];

  /* ---------- Day / night ---------- */
  var root = document.documentElement;
  var toggle = document.getElementById('theme-toggle');

  function currentTheme() {
    return root.getAttribute('data-theme') === 'night' ? 'night' : 'day';
  }

  function syncToggle() {
    if (!toggle) return;
    var night = currentTheme() === 'night';
    toggle.setAttribute('aria-pressed', night ? 'true' : 'false');
    toggle.setAttribute('aria-label', night ? 'Switch to day mode' : 'Switch to night mode');
    var text = toggle.querySelector('.toggle-text');
    if (text) text.textContent = night ? 'day' : 'night';
  }

  function setTheme(theme, persist) {
    root.setAttribute('data-theme', theme);
    if (persist) {
      try { localStorage.setItem('theme', theme); } catch (e) {}
    }
    syncToggle();
  }

  if (toggle) {
    toggle.addEventListener('click', function () {
      setTheme(currentTheme() === 'night' ? 'day' : 'night', true);
    });
  }

  // Follow the OS setting until the visitor picks one themselves.
  if (window.matchMedia) {
    var mq = window.matchMedia('(prefers-color-scheme: dark)');
    var onSystemChange = function (e) {
      var saved = null;
      try { saved = localStorage.getItem('theme'); } catch (err) {}
      if (saved !== 'day' && saved !== 'night') setTheme(e.matches ? 'night' : 'day', false);
    };
    if (mq.addEventListener) mq.addEventListener('change', onSystemChange);
    else if (mq.addListener) mq.addListener(onSystemChange);
  }

  syncToggle();

  /* ---------- Library ---------- */
  var library = document.getElementById('library');
  if (library && typeof window.createTiltBook === 'function') {
    BOOKS.forEach(function (book) {
      var fig = document.createElement('figure');
      fig.className = 'book-entry';
      fig.appendChild(window.createTiltBook(book));

      var cap = document.createElement('figcaption');
      var title = document.createElement('span');
      title.className = 'book-title';
      title.textContent = book.title;
      var byline = document.createElement('span');
      byline.className = 'book-byline mono';
      byline.textContent = book.author + ' · ' + book.year;
      var note = document.createElement('span');
      note.className = 'book-note';
      note.textContent = book.note;
      cap.appendChild(title);
      cap.appendChild(byline);
      cap.appendChild(note);
      fig.appendChild(cap);

      library.appendChild(fig);
    });
  }

  /* ---------- Research visuals ---------- */
  var smamcs = document.getElementById('smamcs-viz');
  if (smamcs && typeof window.mountSmamcsViz === 'function') window.mountSmamcsViz(smamcs, {});

  var magik = document.getElementById('magik-viz');
  if (magik && typeof window.mountMagikViz === 'function') window.mountMagikViz(magik, {});
})();
