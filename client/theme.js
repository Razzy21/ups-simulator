"use strict";
/* Applies the saved colour theme before the page draws, so there is no flash. Loaded without defer. */
(function () {
  var t = null;
  try { t = localStorage.getItem("upsTheme"); } catch (_) { /* storage unavailable */ }
  if (t !== "light" && t !== "dark") t = "dark";
  document.documentElement.setAttribute("data-theme", t);
})();
