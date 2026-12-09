/* 案内だけのページから data-to の先へ移り、許したパラメーター（ALLOWED）だけを引き継ぐ。 */
(function () {
  'use strict';

  var script = document.currentScript;
  var to = script ? script.getAttribute('data-to') : null;
  if (!to) return;

  var ALLOWED = {
    team: /^[a-z]+$/,
    as: /^[ab]$/,
    joined: /^(hidden|overall|axes)$/
  };

  var from = new URLSearchParams(window.location.search);
  var keep = new URLSearchParams();
  Object.keys(ALLOWED).forEach(function (key) {
    var value = from.get(key);
    if (value !== null && ALLOWED[key].test(value)) keep.set(key, value);
  });

  var hashAt = to.indexOf('#');
  var path = hashAt === -1 ? to : to.slice(0, hashAt);
  var hash = hashAt === -1 ? '' : to.slice(hashAt);
  var query = keep.toString();
  window.location.replace(path + (query ? '?' + query : '') + hash);
}());
