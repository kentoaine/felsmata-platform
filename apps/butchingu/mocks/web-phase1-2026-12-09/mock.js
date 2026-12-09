/* ブッチング WEB フェーズ1 モックの動き。通信はしない。保存もしない（読み直すと初期の状態に戻る）。
 *
 * 状態は body の data-variant-<名前> 属性に持つ。
 *   data-set="名前:値"           押すと状態を変える。「;」で複数を順に変える
 *   data-when="名前:値 値"       状態が値のどれかのときだけ表示する。「;」で条件を重ねる
 *   data-mark="名前:値"          状態が値のとき is-on を付ける
 *   data-disabled-when="名前:値" 状態が値のとき、無効の見た目にして操作できなくする
 *   input[data-state=名前]       ラジオ・スイッチと状態を結ぶ
 *   data-requires=ID             そのチェックが入るまで無効
 *   data-requires-when=ID        data-requires を、そのスイッチがオンのときだけ求める
 *   data-requires-input=ID       その欄が空のあいだ無効
 *   data-requires-change=名前    状態が最初の値から変わるまで無効
 *   data-open=ID / data-close    モーダルの開閉
 *   data-copy=ID                 その欄の文字をコピーし、2 秒だけ「コピーしました」
 *   data-flash=文言              押すと 2 秒だけ文言を変える
 *   data-rebase=名前             data-flash のあと、その状態を新しい最初の値にする
 *   data-rebase-now=名前         押したらすぐ、その状態を新しい最初の値にする
 */
(function () {
  'use strict';

  var body = document.body;
  var page = document.querySelector('.page');
  var baseline = {};
  var stageTimer = null;
  var lastFocus = null;
  var taskFilter = { type: 'all', state: null, who: 'all' };

  function getState(group) {
    return body.getAttribute('data-variant-' + group);
  }

  function parseCondition(text) {
    var at = text.indexOf(':');
    return { group: text.slice(0, at).trim(), values: text.slice(at + 1).trim().split(/\s+/) };
  }

  function matches(spec) {
    return spec.split(';').every(function (part) {
      var c = parseCondition(part);
      return c.values.indexOf(getState(c.group)) !== -1;
    });
  }

  function each(selector, fn) {
    Array.prototype.forEach.call(document.querySelectorAll(selector), fn);
  }

  function setEnabled(el, enabled) {
    if (el.tagName === 'BUTTON') {
      el.disabled = !enabled;
    } else if (enabled) {
      el.removeAttribute('aria-disabled');
      el.removeAttribute('tabindex');
    } else {
      el.setAttribute('aria-disabled', 'true');
      el.setAttribute('tabindex', '-1');
    }
  }

  function updateRequirements() {
    each('[data-requires], [data-requires-input], [data-requires-change]', function (el) {
      var ok = true;
      var need = el.getAttribute('data-requires');
      if (need) {
        var when = el.getAttribute('data-requires-when');
        var gate = when ? document.getElementById(when) : null;
        if (!gate || gate.checked) ok = ok && document.getElementById(need).checked;
      }
      var input = el.getAttribute('data-requires-input');
      if (input) ok = ok && document.getElementById(input).value.trim() !== '';
      var change = el.getAttribute('data-requires-change');
      if (change) ok = ok && getState(change) !== baseline[change];
      setEnabled(el, ok);
    });
  }

  function render() {
    each('[data-when]', function (el) {
      el.hidden = !matches(el.getAttribute('data-when'));
    });
    each('[data-set]', function (el) {
      if (el.tagName === 'INPUT') return;
      var on = matches(el.getAttribute('data-set').split(';')[0]);
      if (el.getAttribute('role') === 'tab') el.setAttribute('aria-selected', String(on));
      else if (el.classList.contains('pick')) el.setAttribute('aria-pressed', String(on));
    });
    each('[data-mark]', function (el) {
      el.classList.toggle('is-on', matches(el.getAttribute('data-mark')));
    });
    each('[data-disabled-when]', function (el) {
      var off = matches(el.getAttribute('data-disabled-when'));
      el.classList.toggle('is-disabled', off);
      el.inert = off;
    });
    each('input[data-state]', function (el) {
      var value = getState(el.getAttribute('data-state'));
      el.checked = el.type === 'checkbox' ? value === 'on' : value === el.value;
    });
    var moved = false;
    each('input[type="radio"][data-state]:checked', function (el) {
      if (moved || !el.closest('[hidden]')) return;
      var fallback = document.querySelector('input[data-state="' + el.getAttribute('data-state') + '"][data-fallback]');
      if (fallback) {
        body.setAttribute('data-variant-' + fallback.getAttribute('data-state'), fallback.value);
        moved = true;
      }
    });
    if (moved) {
      render();
      return;
    }
    applyTaskFilter();
    updateRequirements();
  }

  function onStateChange(group, value) {
    if (group !== 'stage') return;
    window.clearTimeout(stageTimer);
    window.scrollTo(0, 0);
    if (value === '3') {
      stageTimer = window.setTimeout(function () {
        if (getState('stage') !== '3') return;
        setState('draft', getState('result') === 'fail' ? 'fallback' : 'ai');
        setState('stage', '4');
      }, 1500);
    }
    if (value === '4') fillDraft();
  }

  function setState(group, value) {
    body.setAttribute('data-variant-' + group, value);
    onStateChange(group, value);
    render();
  }

  function fillDraft() {
    var area = document.getElementById('draft-text');
    if (!area) return;
    var draft = getState('draft');
    area.value = draft === 'manual' ? '' : area.getAttribute('data-text-' + draft) || '';
  }

  function flash(el, text) {
    if (!el.hasAttribute('data-label')) el.setAttribute('data-label', el.textContent);
    el.textContent = text;
    window.clearTimeout(el._flashTimer);
    el._flashTimer = window.setTimeout(function () {
      el.textContent = el.getAttribute('data-label');
      var rebase = el.getAttribute('data-rebase');
      if (rebase) {
        baseline[rebase] = getState(rebase);
        updateRequirements();
      }
    }, 2000);
  }

  function copyFrom(id) {
    var source = document.getElementById(id);
    var text = 'value' in source ? source.value : source.textContent;
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(text).catch(function () { copyBySelection(source); });
    } else {
      copyBySelection(source);
    }
  }

  function copyBySelection(source) {
    if (typeof source.select !== 'function') return;
    source.select();
    document.execCommand('copy');
    source.setSelectionRange(0, 0);
  }

  function openModal(id, opener) {
    var modal = document.getElementById(id);
    if (!modal) return;
    var menu = opener.closest('details');
    if (menu) menu.open = false;
    fillTaskModal(modal, opener);
    lastFocus = opener;
    modal.hidden = false;
    body.classList.add('modal-open');
    if (page) page.inert = true;
    var first = modal.querySelector('input, select, textarea, button, a[href]');
    if (first) first.focus();
  }

  function closeModals() {
    each('.modal-backdrop', function (el) { el.hidden = true; });
    body.classList.remove('modal-open');
    if (page) page.inert = false;
    if (lastFocus) lastFocus.focus();
    lastFocus = null;
  }

  function fillTaskModal(modal, opener) {
    if (!opener.hasAttribute('data-task-title')) return;
    each('[data-slot]', function (slot) {
      if (!modal.contains(slot)) return;
      var key = slot.getAttribute('data-slot');
      slot.textContent = opener.getAttribute('data-task-' + key) || '';
      if (key === 'type') slot.className = 'chip ' + opener.getAttribute('data-task-type-class');
    });
    body.setAttribute('data-variant-taskstate', opener.getAttribute('data-task-state'));
    render();
  }

  function applyTaskFilter() {
    if (!document.querySelector('.task[data-type]')) return;
    each('.task[data-type]', function (task) {
      var who = task.getAttribute('data-who').split(' ');
      var show = (taskFilter.type === 'all' || task.getAttribute('data-type') === taskFilter.type) &&
        (!taskFilter.state || task.getAttribute('data-state') === taskFilter.state) &&
        (taskFilter.who === 'all' || who.indexOf(taskFilter.who) !== -1);
      task.classList.toggle('is-filtered', !show);
    });
    each('[data-count]', function (counter) {
      var column = counter.closest('[data-column]');
      counter.textContent = column.querySelectorAll('.task:not(.is-filtered)').length;
    });
    each('[data-filter-state]', function (chip) {
      chip.setAttribute('aria-pressed', String(chip.getAttribute('data-filter-state') === taskFilter.state));
    });
  }

  document.addEventListener('click', function (event) {
    var el = event.target.closest('[data-set], [data-open], [data-close], [data-copy], [data-flash], [data-filter-state], a[aria-disabled="true"]');
    if (!el) {
      return;
    }
    if (el.getAttribute('aria-disabled') === 'true' || el.disabled) {
      event.preventDefault();
      return;
    }
    if (el.tagName === 'INPUT') return;
    if (el.hasAttribute('data-filter-state')) {
      var state = el.getAttribute('data-filter-state');
      taskFilter.state = taskFilter.state === state ? null : state;
      applyTaskFilter();
    }
    if (el.hasAttribute('data-copy')) {
      copyFrom(el.getAttribute('data-copy'));
      flash(el, 'コピーしました');
    }
    if (el.hasAttribute('data-flash')) flash(el, el.getAttribute('data-flash'));
    if (el.hasAttribute('data-close')) closeModals();
    if (el.hasAttribute('data-set')) {
      el.getAttribute('data-set').split(';').forEach(function (part) {
        var c = parseCondition(part);
        setState(c.group, c.values[0]);
      });
    }
    if (el.hasAttribute('data-rebase-now')) {
      var rebased = el.getAttribute('data-rebase-now');
      baseline[rebased] = getState(rebased);
      updateRequirements();
    }
    if (el.hasAttribute('data-open')) openModal(el.getAttribute('data-open'), el);
  });

  document.addEventListener('click', function (event) {
    if (event.target.classList && event.target.classList.contains('modal-backdrop')) closeModals();
  });

  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape' && body.classList.contains('modal-open')) closeModals();
  });

  document.addEventListener('change', function (event) {
    var el = event.target;
    if (el.hasAttribute('data-state')) {
      var group = el.getAttribute('data-state');
      setState(group, el.type === 'checkbox' ? (el.checked ? 'on' : 'off') : el.value);
      return;
    }
    if (el.name === 'filter-type') taskFilter.type = el.value;
    if (el.name === 'filter-who') taskFilter.who = el.value;
    applyTaskFilter();
    updateRequirements();
  });

  document.addEventListener('input', updateRequirements);

  Array.prototype.forEach.call(body.attributes, function (attr) {
    if (attr.name.indexOf('data-variant-') === 0) baseline[attr.name.slice('data-variant-'.length)] = attr.value;
  });
  render();
})();
