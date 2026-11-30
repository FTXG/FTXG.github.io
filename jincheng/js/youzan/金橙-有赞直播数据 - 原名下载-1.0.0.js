// ==UserScript==
// @name         金橙-有赞直播数据 - 原名下载
// @namespace    https://www.youzan.com/
// @version      1.0.0
// @description  在直播数据下载记录列表的"下载报表"旁添加"原名下载"，用直播名称作为下载文件名
// @match        https://www.youzan.com/v4/live/manage/export-record*
// @grant        none
// @run-at       document-start
// ==/UserScript==

(function () {
    'use strict';

    /* ==================== 工具函数 ==================== */
    // 把直播名称里 Windows 不允许的文件名字符替换掉
    function sanitizeFileName(name) {
        return String(name || '')
            .replace(/[\\/:*?"<>|]/g, '_')
            .replace(/\s+/g, ' ')
            .trim();
    }

    // 根据原始下载链接和直播名称，生成新下载链接
    function buildRenamedUrl(originalHref, liveName) {
        try {
            const url = new URL(originalHref, location.origin);
            const safeName = sanitizeFileName(liveName);
            if (!safeName) return null;
            // attname 是下载文件名，保留原扩展名
            // 原 attname 形如：直播用户_202611170906.csv
            const origAttName = url.searchParams.get('attname') || '';
            const extMatch = origAttName.match(/(\.[A-Za-z0-9]{1,8})$/);
            const ext = extMatch ? extMatch[1] : '.csv';
            url.searchParams.set('attname', safeName + ext);
            return url.toString();
        } catch (e) {
            console.warn('[原名下载] 构造链接失败：', e, originalHref);
            return null;
        }
    }

    /* ==================== 给单行添加按钮 ==================== */
    function processRow(tr) {
        // 取所有 td
        const tds = tr.querySelectorAll(':scope > td.zent-grid-td');
        if (tds.length < 3) return;

        // 第2列：直播名称
        const nameTd = tds[1];
        const nameLink = nameTd.querySelector('a.zent-link');
        const liveName = nameLink ? (nameLink.textContent || '').trim() : '';
        if (!liveName) return;

        // 最后一列：操作
        const opTd = tds[tds.length - 1];

        // 找到原生"下载报表"链接
        const originA = opTd.querySelector('a.zent-link[href*="file.yzcdn.cn"]');
        if (!originA) return;

        // 已添加则跳过
        if (opTd.querySelector('.yz-original-name-download')) return;

        // 生成新的下载链接
        const originalHref = originA.getAttribute('href');
        const newHref = buildRenamedUrl(originalHref, liveName);
        if (!newHref) return;

        // 创建"原名下载"链接
        const newA = document.createElement('a');
        newA.className = 'zent-link yz-original-name-download';
        newA.textContent = '原名下载';
        newA.href = newHref;
        newA.target = '_blank';
        newA.rel = 'noopener noreferrer';
        newA.setAttribute('data-zv', originA.getAttribute('data-zv') || '');
        newA.title = '以直播名称作为文件名下载：' + sanitizeFileName(liveName);
        // 与原链接保持视觉一致，右侧加一点间距
        newA.style.cssText = 'margin-left:12px;';

        // 插到原链接后面
        originA.insertAdjacentElement('afterend', newA);
    }

    /* ==================== 遍历所有行 ==================== */
    function processTable() {
        const rows = document.querySelectorAll('table.zent-grid-table tbody.zent-grid-tbody > tr.zent-grid-tr');
        if (!rows.length) return;
        rows.forEach(processRow);
    }

    /* ==================== 防抖调度 ==================== */
    let timer = null;
    function schedule(delay) {
        if (timer) clearTimeout(timer);
        timer = setTimeout(processTable, delay || 200);
    }

    /* ==================== 监听页面变化 ==================== */
    function startObserver() {
        const obs = new MutationObserver(() => schedule(150));
        obs.observe(document.body, { childList: true, subtree: true });
    }

    /* ==================== 初始化 ==================== */
    function init() {
        if (!document.body) {
            setTimeout(init, 50);
            return;
        }
        schedule(300);
        startObserver();
        setInterval(processTable, 3000);   // 兜底轮询
        window.addEventListener('popstate',   () => schedule(500));
        window.addEventListener('hashchange', () => schedule(500));
        console.log('[原名下载] 脚本已启动');
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();