/* 在顶栏注入「耗材管理」入口，指向同主机的 Spoolman 本体 */
(function () {
  var PORT = 7912;

  function inject() {
    var bar = document.querySelector('mat-toolbar');
    if (!bar) return false;
    if (bar.querySelector('.su-manage-link')) return true;

    var a = document.createElement('a');
    a.className = 'su-manage-link';
    a.href = '//' + location.hostname + ':' + PORT + '/';
    a.target = '_blank';
    a.rel = 'noopener';
    a.title = '打开 Spoolman 耗材管理（新建耗材 / 修改余量 / 查看用量）';
    a.innerHTML =
      '<span class="material-icons">inventory_2</span><span class="su-manage-txt">耗材管理</span>';

    var cam = bar.querySelector('button');
    bar.insertBefore(a, cam || null);
    return true;
  }

  /* 卡片标题汉化
   * 位置以集成源码为准（bambu_lab/sensor.py）：
   *   BambuLabVirtualTraySensor(..., 1, "")  → externalspool   = 左外轴
   *   BambuLabVirtualTraySensor(..., 0, "2") → externalspool2  = 右外轴
   * updater 的 /trays 中：第 2 个 ams 组装的是 externalspool2（=右外轴），
   * external_spool_entity 是 externalspool（=左外轴）。
   */
  function fixTitles() {
    var ams2 = document.querySelectorAll('mat-card.ams-card')[1];
    document.querySelectorAll('mat-card-title').forEach(function (t) {
      var txt = t.textContent.trim();
      if (txt === 'AMS 2') {
        t.textContent = '右外轴 · 外挂料盘';
      } else if (txt === 'External Spool') {
        t.textContent = '左外轴 · 外挂料盘';
      } else if (txt === 'Tray 1') {
        var card = t.closest('mat-card.tray-card');
        if (card && ams2 && card.compareDocumentPosition(ams2) & Node.DOCUMENT_POSITION_PRECEDING) {
          t.textContent = '当前料卷';
        }
      }
    });
  }
  fixTitles();
  new MutationObserver(fixTitles).observe(document.documentElement, {
    childList: true,
    subtree: true,
    characterData: true,
  });

  /* 输入框：把 Material 的浮动标签换成原生 placeholder，避免文字重叠 */
  function fixPlaceholder() {
    document.querySelectorAll('mat-card.tray-card input').forEach(function (i) {
      if (i.dataset.suPh) return;
      i.dataset.suPh = '1';
      i.setAttribute('placeholder', '选择要绑定的料卷');
    });
  }
  fixPlaceholder();
  new MutationObserver(fixPlaceholder).observe(document.documentElement, {
    childList: true,
    subtree: true,
  });

  if (inject()) return;

  var mo = new MutationObserver(function () {
    if (inject()) mo.disconnect();
  });
  mo.observe(document.documentElement, { childList: true, subtree: true });
  setTimeout(function () { mo.disconnect(); }, 20000);
})();
