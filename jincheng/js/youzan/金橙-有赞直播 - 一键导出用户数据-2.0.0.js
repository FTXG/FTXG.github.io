// ==UserScript==
// @name         金橙-有赞直播 - 一键导出用户数据
// @namespace    https://www.youzan.com/
// @version      2.0.0
// @description  在直播列表每行"直播名称"下方添加独立的"导出用户数据"按钮（强内联样式，绝对可见），点击调用导出接口并顶部提示
// @match        https://www.youzan.com/v4/live/manage/list*
// @grant        unsafeWindow
// @run-at       document-start
// ==/UserScript==

(function () {
    'use strict';

    const API_URL = 'https://www.youzan.com/v4/live/api/manageData/createExportRecord.json';
    const pageWin = (typeof unsafeWindow !== 'undefined') ? unsafeWindow : window;
    const LOG = (...a) => console.log('[直播用户数据]', ...a);

    /* ==================== 请求头捕获 ==================== */
    let capturedHeaders = null;

    function normalizeHeaders(h) {
        const out = {};
        if (!h) return out;
        try {
            if (typeof Headers !== 'undefined' && h instanceof Headers) {
                h.forEach((v, k) => { out[k] = v; });
            } else if (Array.isArray(h)) {
                h.forEach(p => { if (p && p.length >= 2) out[p[0]] = p[1]; });
            } else if (typeof h === 'object') {
                Object.keys(h).forEach(k => { out[k] = h[k]; });
            }
        } catch (e) {}
        return out;
    }

    function capture(headers) {
        const obj = normalizeHeaders(headers);
        if (!Object.keys(obj).length) return;
        capturedHeaders = Object.assign({}, capturedHeaders || {}, obj);
    }

    const _fetch = window.fetch;
    window.fetch = function (input, init) {
        try {
            const url = (typeof input === 'string') ? input : (input && input.url) || '';
            if (url.indexOf('youzan.com') !== -1 || url.indexOf('/v4/') !== -1) {
                let headers = init && init.headers;
                if (!headers && typeof Request !== 'undefined' && input instanceof Request) {
                    headers = input.headers;
                }
                capture(headers);
            }
        } catch (e) {}
        return _fetch.apply(this, arguments);
    };

    const _open = XMLHttpRequest.prototype.open;
    const _send = XMLHttpRequest.prototype.send;
    const _setHeader = XMLHttpRequest.prototype.setRequestHeader;

    XMLHttpRequest.prototype.open = function (method, url) {
        this.__yzUrl = url;
        this.__yzHeaders = {};
        return _open.apply(this, arguments);
    };
    XMLHttpRequest.prototype.setRequestHeader = function (name, value) {
        try {
            if (this.__yzUrl && String(this.__yzUrl).indexOf('youzan.com') !== -1) {
                this.__yzHeaders[name] = value;
            }
        } catch (e) {}
        return _setHeader.apply(this, arguments);
    };
    XMLHttpRequest.prototype.send = function () {
        try {
            if (this.__yzUrl && String(this.__yzUrl).indexOf('youzan.com') !== -1) {
                capture(this.__yzHeaders);
            }
        } catch (e) {}
        return _send.apply(this, arguments);
    };

    /* ==================== csrf_token ==================== */
    function getCsrfToken() {
        try {
            if (pageWin._global && pageWin._global.csrf_token) return pageWin._global.csrf_token;
        } catch (e) {}
        try {
            if (window._global && window._global.csrf_token) return window._global.csrf_token;
        } catch (e) {}
        return '';
    }

    /* ==================== 顶部 Toast ==================== */
    let toastTimer = null;
    function showToast(msg, type) {
        const existing = document.getElementById('yz-live-userdata-toast');
        if (existing) existing.remove();
        if (toastTimer) clearTimeout(toastTimer);

        const el = document.createElement('div');
        el.id = 'yz-live-userdata-toast';
        const isErr = type === 'error';
        el.style.cssText = [
            'position:fixed', 'top:20px', 'left:50%',
            'transform:translateX(-50%) translateY(-20px)',
            'background:' + (isErr ? '#c0392b' : '#22a06b'),
            'color:#fff', 'padding:10px 22px', 'border-radius:6px',
            'font-size:14px',
            'font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif',
            'box-shadow:0 6px 20px rgba(0,0,0,.25)',
            'z-index:2147483647', 'opacity:0',
            'transition:opacity .25s ease, transform .25s ease',
            'pointer-events:none', 'max-width:70vw',
            'word-break:break-all', 'white-space:pre-wrap', 'text-align:center'
        ].join(';');
        el.textContent = msg;
        document.body.appendChild(el);

        requestAnimationFrame(() => {
            el.style.opacity = '1';
            el.style.transform = 'translateX(-50%) translateY(0)';
        });

        toastTimer = setTimeout(() => {
            el.style.opacity = '0';
            el.style.transform = 'translateX(-50%) translateY(-20px)';
            setTimeout(() => el.remove(), 300);
        }, 3000);
    }

    /* ==================== 请求导出接口 ==================== */
    async function requestExport(livePlanId, liveTitle) {
        const csrf = getCsrfToken();
        if (!csrf) throw new Error('未获取到 csrf_token（请刷新页面后重试）');

        const headers = new Headers();
        headers.set('Content-Type', 'application/json;charset=UTF-8');
        headers.set('Accept', 'application/json, text/plain, */*');

        if (capturedHeaders) {
            const skip = new Set([
                'cookie', 'host', 'content-length', 'connection',
                'accept-encoding', 'origin', 'referer', 'user-agent',
                'content-type'
            ]);
            Object.keys(capturedHeaders).forEach(k => {
                if (!skip.has(k.toLowerCase())) {
                    try { headers.set(k, capturedHeaders[k]); } catch (e) {}
                }
            });
        }

        const res = await fetch(API_URL, {
            method: 'POST',
            credentials: 'include',
            headers: headers,
            body: JSON.stringify({
                key: 'PRIVATE_LIVE_MEMBER_STAT_EXPORT',
                livePlanId: livePlanId,
                liveTitle: liveTitle,
                keyWord: '',
                csrf_token: csrf
            })
        });

        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
    }

    /* ==================== 创建"导出用户数据"独立按钮 ==================== */
    function createExportBtn(livePlanId, liveTitle) {
        const btn = document.createElement('div');
        btn.className = 'yz-userdata-btn';
        btn.textContent = '⬇ 导出用户数据';
        btn.style.cssText = [
            'display: inline-block',
            'margin-top: 6px',
            'padding: 3px 12px',
            'background: #155bd4',
            'color: #fff',
            'font-size: 12px',
            'line-height: 18px',
            'border-radius: 4px',
            'cursor: pointer',
            'user-select: none',
            'white-space: nowrap',
            'font-weight: 500',
            'box-shadow: 0 1px 3px rgba(21,91,212,.25)',
            'transition: background .15s'
        ].join(';');

        btn.addEventListener('mouseenter', () => { btn.style.background = '#0f47ad'; });
        btn.addEventListener('mouseleave', () => { btn.style.background = '#155bd4'; });

        btn.addEventListener('click', async function (e) {
            e.stopPropagation();
            e.preventDefault();
            if (btn.dataset.busy === '1') return;
            btn.dataset.busy = '1';

            const original = btn.textContent;
            btn.textContent = '⏳ 导出中…';
            btn.style.background = '#8a94a6';
            btn.style.cursor = 'not-allowed';

            try {
                const resp = await requestExport(livePlanId, liveTitle);
                LOG('返回：', resp, '| livePlanId:', livePlanId, '| 标题:', liveTitle);
                if (resp && resp.code === 0) {
                    showToast('导出成功：' + (resp.msg || 'ok'), 'success');
                } else {
                    showToast('导出失败：' + ((resp && resp.msg) || '未知错误'), 'error');
                }
            } catch (err) {
                console.error('[直播用户数据] 请求失败：', err);
                showToast('请求失败：' + err.message, 'error');
            } finally {
                btn.textContent = original;
                btn.style.background = '#155bd4';
                btn.style.cursor = 'pointer';
                delete btn.dataset.busy;
            }
        });

        return btn;
    }

    /* ==================== 清理旧版本在 operations 里插的无效按钮 ==================== */
    function cleanOldButtons() {
        document.querySelectorAll('.operations .custom-user-data-item, .operations .custom-user-data-link')
            .forEach(el => el.remove());
    }

    /* ==================== 遍历每行，在第一列插入按钮 ==================== */
    function processRows() {
        cleanOldButtons();

        const rows = document.querySelectorAll('tr.zent-grid-tr');
        if (!rows.length) return;

        let added = 0;
        rows.forEach(tr => {
            const link = tr.querySelector('a[href*="/v4/live/manage/detail?livePlanId="]');
            if (!link) return;

            const m = (link.getAttribute('href') || '').match(/livePlanId=(\d+)/);
            if (!m) return;
            const livePlanId = m[1];
            const liveTitle = (link.textContent || '').trim();

            // 第一列 td
            const firstTd = tr.querySelector('td.zent-grid-td');
            if (!firstTd) return;
            const dbi = firstTd.querySelector('.DBiHR');
            if (!dbi) return;

            // 幂等
            if (firstTd.querySelector('.yz-userdata-btn')) return;

            const btn = createExportBtn(livePlanId, liveTitle);
            // 直接追加到 td 里、DBiHR 之后，独立于 zent 表格布局，100% 可见
            firstTd.appendChild(btn);
            added++;
        });

        if (added > 0) LOG(`本轮插入 ${added} 个"导出用户数据"按钮`);
    }

    /* ==================== 调度与监听 ==================== */
    let processTimer = null;
    function scheduleProcess(delay) {
        if (processTimer) clearTimeout(processTimer);
        processTimer = setTimeout(processRows, delay || 200);
    }

    function startObserver() {
        const obs = new MutationObserver(() => scheduleProcess(200));
        obs.observe(document.body, { childList: true, subtree: true });
    }

    function init() {
        if (!document.body) {
            setTimeout(init, 50);
            return;
        }

        LOG('脚本已启动 | 请求头捕获：' +
            (capturedHeaders ? Object.keys(capturedHeaders).length + ' 项' : '等待中') +
            ' | csrf_token：' + (getCsrfToken() ? '已就绪' : '等待中'));

        scheduleProcess(300);
        startObserver();
        setInterval(processRows, 3000);
        window.addEventListener('popstate', () => scheduleProcess(500));
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();