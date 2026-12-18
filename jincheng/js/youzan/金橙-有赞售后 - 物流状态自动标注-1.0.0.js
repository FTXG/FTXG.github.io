// ==UserScript==
// @name         金橙-有赞售后 - 物流状态自动标注
// @namespace    https://www.youzan.com/
// @version      1.0.1
// @description  在待商家处理的售后页面，自动查询每笔订单的物流状态，标注「退回/未退回/未上传单号/无物流信息」（含取消寄件判定）
// @match        https://www.youzan.com/v4/trade/refunds*
// @grant        none
// @run-at       document-start
// ==/UserScript==

(function () {
    'use strict';

    /* ================= 配置 ================= */
    const DELAY_MS  = 250;   // 每个请求间隔（防限流）
    const MAX_RETRY = 2;     // 单个订单失败重试次数
    const RETRY_WAIT = 800;  // 重试等待
    /* ======================================== */

    /* ---------- 退回类关键字（新增关键字只需改这里） ---------- */
    const RETURN_KEYWORDS = ['退回', '取消寄件'];

    function isReturnText(str) {
        const s = String(str || '');
        return RETURN_KEYWORDS.some(k => s.indexOf(k) !== -1);
    }

    let capturedHeaders = null;
    const orderCache = new Map();   // orderNo -> status
    let queue = Promise.resolve();
    let scanTimer = null;
    let lastScanTime = 0;

    const sleep = ms => new Promise(r => setTimeout(r, ms));

    /* ---------- 工具：请求头处理 ---------- */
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
        capturedHeaders = Object.assign({}, capturedHeaders || {}, headers);
    }

    /* ---------- 1. 拦截请求，捕获请求头 ---------- */
    const _fetch = window.fetch;
    window.fetch = function (input, init) {
        try {
            const url = (typeof input === 'string') ? input : (input && input.url) || '';
            if (url.indexOf('youzan.com') !== -1) {
                let headers = init && init.headers;
                if (!headers && typeof Request !== 'undefined' && input instanceof Request) {
                    headers = input.headers;
                }
                const obj = normalizeHeaders(headers);
                if (Object.keys(obj).length) capture(obj);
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
                const obj = this.__yzHeaders;
                if (Object.keys(obj).length) capture(obj);
            }
        } catch (e) {}
        return _send.apply(this, arguments);
    };

    /* ---------- 2. 查询物流 ---------- */
    async function fetchLogistics(orderNo) {
        const url = `https://www.youzan.com/v4/trade/order/detail/getDeliveryList.json?orderNo=${encodeURIComponent(orderNo)}`;

        const headers = new Headers();
        headers.set('Accept', 'application/json, text/plain, */*');

        if (capturedHeaders) {
            // 这些由浏览器自动处理，手动设置会报错
            const skip = new Set([
                'cookie', 'host', 'content-length', 'connection',
                'accept-encoding', 'origin', 'referer', 'user-agent'
            ]);
            Object.keys(capturedHeaders).forEach(k => {
                if (!skip.has(k.toLowerCase())) {
                    try { headers.set(k, capturedHeaders[k]); } catch (e) {}
                }
            });
        }

        const res = await fetch(url, {
            method: 'GET',
            credentials: 'include',
            headers: headers
        });

        if (!res.ok) throw new Error('HTTP ' + res.status);
        const text = await res.text();
        try {
            return JSON.parse(text);
        } catch (e) {
            throw new Error('返回非 JSON：' + text.slice(0, 120));
        }
    }

    /* ---------- 3. 状态分析 ---------- */
    function analyzeStatus(resp) {
        // 情况 A：接口返回 {"code":0,"msg":"success"}，没有 data 字段（或 data 为空）
        if (!resp || !resp.data || !Array.isArray(resp.data) || resp.data.length === 0) {
            return '未上传单号发出';
        }

        // 情况 B：有 data，但首个元素没有 expressDetail 字段
        const first = resp.data[0];
        if (!first || !first.expressDetail) {
            return '无物流信息';
        }

        const detail = first.expressDetail;
        const state = String(detail.state || '');
        const progressInfo = detail.expressProgressInfo || '';
        if (!progressInfo || progressInfo == '') {
            return '有单号，无物流信息';
        }

        // 解析 expressProgressInfo，查找"退回"类关键字
        // 命中任一关键字即视为退回（部分订单轨迹显示为"取消寄件"）
        let hasReturn = false;
        try {
            const arr = JSON.parse(progressInfo);
            if (Array.isArray(arr)) {
                hasReturn = arr.some(item => isReturnText(item && item.context));
            }
        } catch (e) {
            hasReturn = isReturnText(progressInfo);
        }

        const isSigned = state.indexOf('已签收') !== -1;

        if (hasReturn) {
            return isSigned ? '退回已签收' : '退回运输中';
        }
        return isSigned ? '未退回已签收' : '未退回运输中';
    }

    /* ---------- 4. 徽章样式 ---------- */
    function statusStyle(status) {
        switch (status) {
            case '退回已签收': return { bg: '#ffe8e8', fg: '#c0392b', border: '#ffbdbd' };
            case '退回运输中': return { bg: '#fff3e0', fg: '#d97706', border: '#ffd699' };
            case '未退回已签收': return { bg: '#e8f8ef', fg: '#1a7f4b', border: '#b7e6cb' };
            case '未退回运输中': return { bg: '#e8f0ff', fg: '#2f6bff', border: '#b7cdff' };
            case '未上传单号发出': return { bg: '#f5f7fa', fg: '#5b6474', border: '#dfe3ea' };
            case '无物流信息': return { bg: '#f5f7fa', fg: '#8a94a6', border: '#dfe3ea' };
            case '查询中…': return { bg: '#f0f2f5', fg: '#8a94a6', border: '#dfe3ea' };
            case '查询失败': return { bg: '#fdecec', fg: '#c0392b', border: '#ffbdbd' };
            default: return { bg: '#f5f7fa', fg: '#333', border: '#dfe3ea' };
        }
    }

    function createBadge(status) {
        const span = document.createElement('span');
        span.className = 'yz-logistics-badge';
        const c = statusStyle(status);
        span.style.cssText = [
            'display:inline-block',
            'margin-left:8px',
            'padding:1px 8px',
            'border-radius:10px',
            'font-size:12px',
            'font-weight:500',
            'line-height:18px',
            'vertical-align:middle',
            `background:${c.bg}`,
            `color:${c.fg}`,
            `border:1px solid ${c.border}`,
            'white-space:nowrap'
        ].join(';');
        span.textContent = status;
        return span;
    }

    function updateBadge(container, status) {
        let badge = container.querySelector('.yz-logistics-badge');
        if (!badge) {
            badge = createBadge(status);
            container.appendChild(badge);
        } else {
            const c = statusStyle(status);
            badge.textContent = status;
            badge.style.background = c.bg;
            badge.style.color = c.fg;
            badge.style.border = `1px solid ${c.border}`;
        }
    }

    /* ---------- 5. 单个订单处理 ---------- */
    async function processOrder(orderNo, container) {
        // 已缓存
        if (orderCache.has(orderNo)) {
            updateBadge(container, orderCache.get(orderNo));
            return;
        }

        updateBadge(container, '查询中…');

        let lastErr = null;
        for (let i = 0; i <= MAX_RETRY; i++) {
            try {
                const resp = await fetchLogistics(orderNo);
                const status = analyzeStatus(resp);
                orderCache.set(orderNo, status);
                updateBadge(container, status);
                console.log(`[有赞物流] ${orderNo} → ${status}`, resp);
                return;
            } catch (e) {
                lastErr = e;
                if (i < MAX_RETRY) await sleep(RETRY_WAIT);
            }
        }
        updateBadge(container, '查询失败');
        console.warn(`[有赞物流] ${orderNo} 查询失败：`, lastErr);
    }

    /* ---------- 6. 扫描页面 ---------- */
    function scanAndProcess() {
        const links = document.querySelectorAll('a[href*="/v4/trade/order/detail?orderNo="]');
        if (!links.length) return;

        links.forEach(link => {
            const href = link.getAttribute('href') || '';
            const m = href.match(/orderNo=([^&]+)/);
            if (!m) return;
            const orderNo = decodeURIComponent(m[1]);
            if (!orderNo) return;

            // 找承载徽章的容器（优先订单编号所在的那一行）
            const container = link.closest('.fJ7gc') || link.parentElement;
            if (!container) return;

            // 已处理过同一个 orderNo 的容器
            if (container.__yzOrderNo === orderNo) {
                if (orderCache.has(orderNo)) {
                    updateBadge(container, orderCache.get(orderNo));
                }
                return;
            }
            container.__yzOrderNo = orderNo;

            // 排队，串行处理
            queue = queue.then(async () => {
                await processOrder(orderNo, container);
                await sleep(DELAY_MS);
            });
        });
    }

    function scheduleScan() {
        const now = Date.now();
        if (now - lastScanTime < 200) return;
        lastScanTime = now;
        if (scanTimer) clearTimeout(scanTimer);
        scanTimer = setTimeout(scanAndProcess, 300);
    }

    /* ---------- 7. 启动 ---------- */
    function startObserver() {
        const obs = new MutationObserver(scheduleScan);
        obs.observe(document.body, {
            childList: true,
            subtree: true
        });
    }

    function waitForBody(cb) {
        if (document.body) return cb();
        const ob = new MutationObserver(() => {
            if (document.body) {
                ob.disconnect();
                cb();
            }
        });
        ob.observe(document.documentElement, { childList: true });
    }

    function init() {
        waitForBody(() => {
            startObserver();
            // 首次延迟扫描，等页面渲染完
            setTimeout(scanAndProcess, 1200);
            // 兜底：定时检查（防止 React 懒渲染导致的漏扫）
            setInterval(scheduleScan, 3000);
            console.log('[有赞物流] 脚本已启动，正在扫描页面订单…');
        });
    }

    init();

})();