// Applies the saved light/dark choice before the app draws, so the screen doesn't flash.
(function () {
  try {
    var choice = localStorage.getItem('dg-appearance');
    if (choice === 'light' || choice === 'dark') {
      document.documentElement.setAttribute('data-theme', choice);
      var color = choice === 'dark' ? '#0C0A09' : '#F5F3F0';
      var metas = document.querySelectorAll('meta[name="theme-color"]');
      for (var i = 0; i < metas.length; i++) metas[i].setAttribute('content', color);
    }
  } catch {
    // Storage can be blocked; the phone's setting applies then.
  }
})();
