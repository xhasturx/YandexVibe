module.exports = {
  activate: function (api) {
    var settings = Object.assign({ enabled: true, opacity: 55, blur: 0, fit: 'cover' }, api.settings.get() || {});
    settings.enabled = settings.enabled !== false;
    settings.opacity = Math.max(10, Math.min(100, Number(settings.opacity) || 55));
    settings.blur = Math.max(0, Math.min(24, Number(settings.blur) || 0));
    if (['cover', 'contain', 'fill'].indexOf(settings.fit) === -1) settings.fit = 'cover';
    var gifDataUrl = api.storage.get('gifDataUrl') || '';
    var modal = document.getElementById('settingsModal');
    var nav = modal ? modal.querySelector('.settings-sections-nav') : null;
    if (!modal || !nav) return function () {};
    var dialog = modal.querySelector('.settings-modal') || modal;
    var reopenPanel = Boolean(modal.querySelector('.gif-background-panel:not([hidden])'));
    modal.querySelectorAll('[data-settings-section="gif-background"], .gif-background-panel').forEach(function (element) { element.remove(); });
    document.querySelectorAll('.gif-background-overlay').forEach(function (element) { element.remove(); });
    var button = document.createElement('button');
    button.type = 'button';
    button.dataset.settingsSection = 'gif-background';
    button.dataset.pluginId = 'gif-background';
    button.textContent = 'Гифка';
    nav.appendChild(button);
    var panel = document.createElement('section');
    panel.className = 'gif-background-panel';
    panel.dataset.pluginId = 'gif-background';
    panel.hidden = true;
    panel.innerHTML = '<h3>Гифка на фоне</h3>' +
      '<p>Выберите GIF-картинку. Она появится на фоне окна текста над плеером и в караоке.</p>' +
      '<label class="gif-background-toggle"><span><strong>Показывать гифку</strong><small>Можно временно выключить фон, не удаляя выбранный файл.</small></span><input class="gif-enabled" type="checkbox"></label>' +
      '<div class="gif-background-picker"><img class="gif-preview" alt="" hidden><div><strong>Файл GIF</strong><small>Максимум 3 МБ. Картинка хранится локально в YandexVibe.</small><div class="gif-background-actions"><label class="gif-choose">Выбрать гифку<input class="gif-file" type="file" accept="image/gif,.gif" hidden></label><button type="button" class="gif-remove">Убрать</button></div></div></div>' +
      '<label class="gif-background-control"><span>Непрозрачность <b class="gif-opacity-value"></b></span><input class="gif-opacity" type="range" min="10" max="100" step="1"></label>' +
      '<label class="gif-background-control"><span>Размытие <b class="gif-blur-value"></b></span><input class="gif-blur" type="range" min="0" max="24" step="1"></label>' +
      '<label class="gif-background-control"><span>Заполнение фона</span><select class="gif-fit"><option value="cover">Заполнить с обрезкой</option><option value="contain">Вписать целиком</option><option value="fill">Растянуть</option></select></label>' +
      '<p class="gif-background-status" aria-live="polite"></p>';
    nav.parentNode.insertBefore(panel, nav);
    var enabledInput = panel.querySelector('.gif-enabled');
    var fileInput = panel.querySelector('.gif-file');
    var removeButton = panel.querySelector('.gif-remove');
    var preview = panel.querySelector('.gif-preview');
    var opacityInput = panel.querySelector('.gif-opacity');
    var opacityValue = panel.querySelector('.gif-opacity-value');
    var blurInput = panel.querySelector('.gif-blur');
    var blurValue = panel.querySelector('.gif-blur-value');
    var fitSelect = panel.querySelector('.gif-fit');
    var statusEl = panel.querySelector('.gif-background-status');
    var hiddenSections = [];
    function setStatus(message) { statusEl.textContent = message || ''; }
    function restoreSections() {
      hiddenSections.forEach(function (item) { item.element.style.display = item.display; });
      hiddenSections = [];
    }
    function showPanel() {
      restoreSections();
      modal.querySelectorAll('.settings-group, .plugins-settings-panel').forEach(function (element) {
        hiddenSections.push({ element: element, display: element.style.display });
        element.style.display = 'none';
      });
      panel.hidden = false;
      dialog.classList.remove('settings-tab-plugins');
      dialog.classList.add('settings-tab-gif-background');
      nav.querySelectorAll('button').forEach(function (item) { item.classList.toggle('active', item === button); });
      dialog.scrollTop = 0;
    }
    function hidePanel() {
      panel.hidden = true;
      dialog.classList.remove('settings-tab-gif-background');
      restoreSections();
    }
    function navClick(event) {
      var target = event.target.closest('button[data-settings-section]');
      if (target && target !== button) hidePanel();
    }
    button.addEventListener('click', function (event) { event.stopPropagation(); showPanel(); });
    nav.addEventListener('click', navClick, true);
    function syncControls() {
      enabledInput.checked = settings.enabled !== false;
      opacityInput.value = settings.opacity;
      opacityValue.textContent = settings.opacity + '%';
      blurInput.value = settings.blur;
      blurValue.textContent = settings.blur + ' px';
      fitSelect.value = settings.fit;
      preview.hidden = !gifDataUrl;
      if (gifDataUrl) preview.src = gifDataUrl;
      removeButton.disabled = !gifDataUrl;
    }
    function ensureOverlay(target, className, afterSelector) {
      if (!target) return null;
      var overlay = target.querySelector(':scope > .' + className.split(' ').join('.'));
      if (!overlay) {
        overlay = document.createElement('div');
        overlay.className = className;
        overlay.setAttribute('aria-hidden', 'true');
        var after = afterSelector ? target.querySelector(afterSelector) : null;
        if (after && after.parentNode === target) target.insertBefore(overlay, after.nextSibling);
        else target.insertBefore(overlay, target.firstChild);
      }
      return overlay;
    }
    function apply() {
      var show = settings.enabled !== false && Boolean(gifDataUrl);
      var overlays = [
        ensureOverlay(document.querySelector('.lyrics-window'), 'gif-background-overlay gif-background-overlay-lyrics', null),
        ensureOverlay(document.getElementById('karaokeOverlay'), 'gif-background-overlay gif-background-overlay-karaoke', '.karaoke-bg')
      ];
      overlays.forEach(function (overlay) {
        if (!overlay) return;
        overlay.style.display = show ? 'block' : 'none';
        overlay.style.backgroundImage = show ? 'url("' + gifDataUrl + '")' : 'none';
        overlay.style.opacity = String(Math.max(0, Math.min(100, Number(settings.opacity) || 0)) / 100);
        overlay.style.filter = 'blur(' + (Number(settings.blur) || 0) + 'px)';
        overlay.style.backgroundSize = settings.fit === 'fill' ? '100% 100%' : settings.fit;
      });
    }
    var observer = new MutationObserver(function () {
      if (document.querySelector('.gif-background-overlay-lyrics') && document.querySelector('.gif-background-overlay-karaoke')) return;
      apply();
    });
    observer.observe(document.body, { childList: true, subtree: true });
    var saveQueue = Promise.resolve();
    var pendingSaves = 0;
    var pendingLocalSettings = {};
    function saveSettings(partial) {
      settings = Object.assign({}, settings, partial);
      pendingLocalSettings = Object.assign({}, pendingLocalSettings, partial);
      syncControls();
      apply();
      pendingSaves++;
      saveQueue = saveQueue.then(async function () {
        var snapshot = Object.assign({}, settings);
        try {
          var saved = await api.settings.set(snapshot);
          settings = Object.assign({}, saved, pendingLocalSettings);
        } catch (error) {
          setStatus('Не удалось сохранить настройку гифки.');
        }
        pendingSaves--;
        if (!pendingSaves) pendingLocalSettings = {};
        syncControls();
        apply();
      });
      return saveQueue;
    }
    fileInput.addEventListener('change', function () {
      var file = fileInput.files && fileInput.files[0];
      if (!file) return;
      if (file.type !== 'image/gif' && !/\.gif$/i.test(file.name)) {
        setStatus('Нужна именно GIF-картинка.');
        return;
      }
      if (file.size > 3 * 1024 * 1024) {
        setStatus('GIF слишком тяжёлая. Максимум 3 МБ, иначе YandexVibe может не сохранить её.');
        return;
      }
      var reader = new FileReader();
      reader.onload = function () {
        var candidate = String(reader.result || '');
        if (candidate.indexOf('data:image/gif;base64,R0lGOD') !== 0) { setStatus('Файл не похож на настоящую GIF-картинку.'); return; }
        var previousSaved = api.storage.get('gifDataUrl') || '';
        gifDataUrl = candidate;
        api.storage.set('gifDataUrl', gifDataUrl);
        var saved = api.storage.get('gifDataUrl') === gifDataUrl;
        syncControls();
        apply();
        setStatus(saved ? 'Гифка поставлена на фон окна текста и караоке.' : previousSaved ? 'Гифка показана сейчас, но не сохранилась. После перезапуска вернётся предыдущая гифка. Попробуйте файл полегче.' : 'Гифка показана сейчас, но не сохранилась для следующего запуска. Попробуйте файл полегче.');
      };
      reader.onerror = function () { setStatus('Не удалось прочитать GIF-картинку.'); };
      reader.readAsDataURL(file);
      fileInput.value = '';
    });
    removeButton.addEventListener('click', function () {
      gifDataUrl = '';
      api.storage.remove('gifDataUrl');
      syncControls();
      apply();
      setStatus('Гифка убрана с фона.');
    });
    enabledInput.addEventListener('change', function () { saveSettings({ enabled: enabledInput.checked }); });
    opacityInput.addEventListener('input', function () {
      settings.opacity = Number(opacityInput.value);
      opacityValue.textContent = settings.opacity + '%';
      apply();
    });
    opacityInput.addEventListener('change', function () { saveSettings({ opacity: Number(opacityInput.value) }); });
    blurInput.addEventListener('input', function () {
      settings.blur = Number(blurInput.value);
      blurValue.textContent = settings.blur + ' px';
      apply();
    });
    blurInput.addEventListener('change', function () { saveSettings({ blur: Number(blurInput.value) }); });
    fitSelect.addEventListener('change', function () { saveSettings({ fit: fitSelect.value }); });
    api.on('settingschange', function (event) {
      if (event && event.pluginId && event.pluginId !== 'gif-background') return;
      settings = Object.assign({}, settings, event.settings || {}, pendingSaves ? pendingLocalSettings : {});
      syncControls();
      apply();
    });
    syncControls();
    apply();
    if (reopenPanel) showPanel();
    return function () {
      var wasOpen = !panel.hidden;
      observer.disconnect();
      nav.removeEventListener('click', navClick, true);
      hidePanel();
      if (wasOpen) nav.querySelectorAll('button').forEach(function (item) { item.classList.toggle('active', item.dataset.settingsSection === 'main'); });
      document.querySelectorAll('[data-settings-section="gif-background"], .gif-background-panel, .gif-background-overlay').forEach(function (element) { element.remove(); });
    };
  }
};
