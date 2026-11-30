// ==UserScript==
// @name         金橙-有赞直播用户数据统计
// @namespace    https://www.youzan.com/
// @version      1.3.1
// @description  在单场直播数据页统计指定 shareUserName 的人数和 GMV 总和（含权限校验）
// @match        https://www.youzan.com/v4/live/manage/detail*
// @grant        none
// @run-at       document-idle
// ==/UserScript==

(async function () {
    'use strict';

    /* ================= 权限校验（混淆，不展示在 UI） ================= */
    const _p = 'aHR0cHM6Ly9mdHhnLmdpdGh1Yi5pby9hcmVhL2pzL2FyZWEuanM=';
    const _u = atob(_p);
    const _m = 100;

    try {
        const _r = await fetch(_u, { cache: 'no-store' });
        if (!_r.ok) return;
        const _t = await _r.text();
        if (!_t || _t.length < _m) return;
    } catch (e) {
        return;
    }

    /* ================= 配置 ================= */
    const PAGE_SIZE   = 50;
    const MAX_RECORDS = 3500;
    const MAX_PAGES   = Math.ceil(MAX_RECORDS / PAGE_SIZE);
    const API_PATH    = '/v4/live/api/manageData/pageQueryLiveMemberStat.json';

    /* ================= 状态 ================= */
    let allUsers = [];
    let allTotal = 0;
    let fetchedCount = 0;
    let loading = false;
    let loaded = false;
    let loadedForPlanId = null;
    let container = null;
    let dotEl = null;
    let panelEl = null;
    let inputEl = null;
    let statusEl = null;
    let resultEl = null;
    let countEl = null;
    let gmvEl = null;
    let refreshBtn = null;

    /* ================= 工具 ================= */
    function getLivePlanId() {
        try {
            const params = new URLSearchParams(location.search);
            return params.get('livePlanId') || '';
        } catch (e) { return ''; }
    }

    function clamp(v, min, max) {
        return Math.max(min, Math.min(v, max));
    }

    /* ================= 数据抓取（GMV 倒序，最多 3500 条） ================= */
    async function fetchAllUsers(livePlanId, onProgress) {
        const all = [];
        let page = 1;
        let totalCount = 0;

        while (page <= MAX_PAGES) {
            const url = `${location.origin}${API_PATH}` +
                        `?livePlanId=${encodeURIComponent(livePlanId)}` +
                        `&page=${page}` +
                        `&pageSize=${PAGE_SIZE}` +
                        `&order=desc` +
                        `&orderBy=gmv` +
                        `&keyWord=`;

            const res = await fetch(url, {
                credentials: 'include',
                headers: { 'Accept': 'application/json, text/plain, */*' },
                cache: 'no-store'
            });
            if (!res.ok) throw new Error('HTTP ' + res.status);

            const json = await res.json();
            if (!json || json.code !== 0) throw new Error((json && json.msg) || '接口异常');

            const items = (json.data && json.data.items) || [];
            totalCount = (json.data && json.data.paginator && json.data.paginator.totalCount) || 0;

            const remain = MAX_RECORDS - all.length;
            if (remain <= 0) break;

            const take = items.slice(0, remain);
            all.push(...take);

            const displayTotal = Math.min(totalCount, MAX_RECORDS);
            if (onProgress) onProgress(all.length, displayTotal);

            if (items.length === 0) break;
            if (all.length >= MAX_RECORDS) break;
            if (totalCount && all.length >= totalCount) break;
            page++;
        }

        return { users: all, total: totalCount, fetched: all.length };
    }

    /* ================= 统计 ================= */
    function calcStats(keyword) {
        const kw = String(keyword || '').trim();
        if (!kw) return { count: 0, gmvSum: 0 };
        let count = 0;
        let gmvRaw = 0;
        for (const u of allUsers) {
            if (String(u.shareUserName || '').trim() === kw) {
                count++;
                gmvRaw += Number(u.gmv) || 0;
            }
        }
        return { count, gmvSum: gmvRaw / 100 };
    }

    /* ================= UI 构建 ================= */
    function buildUI() {
        if (container) return;

        container = document.createElement('div');
        container.style.cssText = `
            position: fixed;
            left: calc(100vw - 60px);
            top: 160px;
            z-index: 2147483500;
            font-family: -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;
            font-size: 13px;
            color: #333;
        `;

        dotEl = document.createElement('div');
        dotEl.textContent = '统计';
        dotEl.title = '直播用户数据统计（可拖动）';
        dotEl.style.cssText = `
            width: 40px; height: 40px; border-radius: 50%;
            background: #eef1f5;
            color: #5b6474;
            display: flex; align-items: center; justify-content: center;
            cursor: move;
            font-size: 12px; font-weight: 500;
            box-shadow: 0 2px 8px rgba(0,0,0,.06);
            user-select: none;
            border: 1px solid #e1e5eb;
            opacity: 0.85;
            transition: opacity .15s, background .15s;
        `;
        dotEl.addEventListener('mouseenter', () => { dotEl.style.opacity = '1'; dotEl.style.background = '#e5e9f0'; });
        dotEl.addEventListener('mouseleave', () => { dotEl.style.opacity = '0.85'; dotEl.style.background = '#eef1f5'; });

        panelEl = document.createElement('div');
        panelEl.style.cssText = `
            width: 320px;
            background: #fff;
            border: 1px solid #e5e8ee;
            border-radius: 8px;
            box-shadow: 0 6px 24px rgba(0,0,0,.08);
            overflow: hidden;
            display: none;
        `;
        panelEl.innerHTML = `
            <div class="yz-header" style="
                padding: 8px 12px;
                background: #f9fafb;
                border-bottom: 1px solid #eef0f4;
                display: flex; align-items: center; justify-content: space-between;
                cursor: move;
                user-select: none;
            ">
                <span style="font-weight:600;font-size:13px;color:#333;">直播用户数据统计</span>
                <span class="yz-collapse" title="收起" style="
                    cursor: pointer; color: #8a94a6; font-size: 18px; line-height: 1;
                    padding: 0 4px;
                ">—</span>
            </div>
            <div style="padding: 10px 12px;">
                <div style="display:flex;gap:6px;margin-bottom:8px;">
                    <input type="text" class="yz-input" placeholder="shareUserName 精确匹配"
                        style="
                            flex:1; padding: 6px 8px; border: 1px solid #dfe3ea;
                            border-radius: 5px; font-size: 12px; outline: none;
                            box-sizing: border-box;
                        ">
                    <button class="yz-btn-calc" style="
                        padding: 6px 14px; border: none; border-radius: 5px;
                        background: #5b8cff; color: #fff; font-size: 12px; font-weight: 500;
                        cursor: pointer;
                    ">统计</button>
                </div>
                <div class="yz-status" style="
                    color: #8a94a6; font-size: 12px; margin-bottom: 8px;
                    min-height: 16px; line-height: 1.5;
                ">输入 shareUserName 后点击统计（按 GMV 倒序，最多取前 3500 条）</div>
                <div class="yz-result" style="display:none;">
                    <div style="display:flex;justify-content:space-between;padding:6px 8px;background:#f7f9fc;border-radius:5px;margin-bottom:6px;font-size:12px;">
                        <span style="color:#8a94a6;">匹配人数</span>
                        <span class="yz-count" style="font-weight:600;color:#333;">0</span>
                    </div>
                    <div style="display:flex;justify-content:space-between;padding:6px 8px;background:#f7f9fc;border-radius:5px;font-size:12px;">
                        <span style="color:#8a94a6;">GMV 总和</span>
                        <span class="yz-gmv" style="font-weight:600;color:#22a06b;">¥0.00</span>
                    </div>
                </div>
                <div style="margin-top:8px;display:flex;justify-content:flex-end;">
                    <button class="yz-btn-refresh" style="
                        padding: 4px 10px; border: 1px solid #dfe3ea; border-radius: 4px;
                        background: #fff; color: #666; font-size: 12px; cursor: pointer;
                        display: none;
                    ">刷新数据</button>
                </div>
            </div>
        `;

        inputEl = panelEl.querySelector('.yz-input');
        statusEl = panelEl.querySelector('.yz-status');
        resultEl = panelEl.querySelector('.yz-result');
        countEl = panelEl.querySelector('.yz-count');
        gmvEl = panelEl.querySelector('.yz-gmv');
        refreshBtn = panelEl.querySelector('.yz-btn-refresh');

        container.appendChild(dotEl);
        container.appendChild(panelEl);
        document.body.appendChild(container);

        dotEl.addEventListener('click', () => expand());
        panelEl.querySelector('.yz-collapse').addEventListener('click', (e) => {
            e.stopPropagation();
            collapse();
        });

        panelEl.querySelector('.yz-btn-calc').addEventListener('click', () => triggerStats());
        inputEl.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') triggerStats();
        });

        refreshBtn.addEventListener('click', async () => {
            if (refreshBtn.disabled) return;
            const kw = String(inputEl.value || '').trim();
            if (!kw) {
                setStatus('请先输入 shareUserName 再刷新', '#a06b00');
                inputEl.focus();
                return;
            }
            refreshBtn.disabled = true;
            refreshBtn.textContent = '刷新中…';
            try {
                const ok = await loadData(true);
                if (ok) doStats();
            } finally {
                refreshBtn.disabled = false;
                refreshBtn.textContent = '刷新数据';
            }
        });

        makeDraggable(dotEl);
        makeDraggable(panelEl.querySelector('.yz-header'));
    }

    function makeDraggable(handle) {
        let isDown = false;
        let moved = false;
        let startX = 0, startY = 0, startLeft = 0, startTop = 0;

        handle.addEventListener('mousedown', (e) => {
            if (e.button !== 0) return;
            isDown = true;
            moved = false;
            startX = e.clientX;
            startY = e.clientY;
            const rect = container.getBoundingClientRect();
            startLeft = rect.left;
            startTop = rect.top;
            container.style.left = rect.left + 'px';
            container.style.top = rect.top + 'px';
            container.style.right = 'auto';

            const onMove = (ev) => {
                if (!isDown) return;
                const dx = ev.clientX - startX;
                const dy = ev.clientY - startY;
                if (!moved && (Math.abs(dx) > 3 || Math.abs(dy) > 3)) moved = true;
                if (!moved) return;
                const cRect = container.getBoundingClientRect();
                let newLeft = startLeft + dx;
                let newTop = startTop + dy;
                newLeft = clamp(newLeft, 0, window.innerWidth - cRect.width);
                newTop = clamp(newTop, 0, window.innerHeight - cRect.height);
                container.style.left = newLeft + 'px';
                container.style.top = newTop + 'px';
            };

            const onUp = () => {
                isDown = false;
                document.removeEventListener('mousemove', onMove);
                document.removeEventListener('mouseup', onUp);
                if (moved) setTimeout(() => { moved = false; }, 0);
            };

            document.addEventListener('mousemove', onMove);
            document.addEventListener('mouseup', onUp);
            e.preventDefault();
        });

        handle.addEventListener('click', (e) => {
            if (moved) {
                e.stopPropagation();
                e.stopImmediatePropagation();
                e.preventDefault();
            }
        }, true);
    }

    function expand() {
        dotEl.style.display = 'none';
        panelEl.style.display = 'block';
        setTimeout(() => {
            const rect = container.getBoundingClientRect();
            const m = 10;
            if (rect.right > window.innerWidth - m) {
                container.style.left = (window.innerWidth - rect.width - m) + 'px';
                container.style.right = 'auto';
            }
            if (rect.bottom > window.innerHeight - m) {
                container.style.top = (window.innerHeight - rect.height - m) + 'px';
            }
            if (rect.left < m) container.style.left = m + 'px';
            if (rect.top < m) container.style.top = m + 'px';
        }, 0);
    }

    function collapse() {
        panelEl.style.display = 'none';
        dotEl.style.display = 'flex';
        setTimeout(() => {
            const rect = container.getBoundingClientRect();
            const m = 5;
            if (rect.right > window.innerWidth - m) {
                container.style.left = (window.innerWidth - rect.width - m) + 'px';
                container.style.right = 'auto';
            }
            if (rect.bottom > window.innerHeight - m) {
                container.style.top = (window.innerHeight - rect.height - m) + 'px';
            }
            if (rect.left < m) container.style.left = m + 'px';
            if (rect.top < m) container.style.top = m + 'px';
        }, 0);
    }

    function setStatus(text, color) {
        if (!statusEl) return;
        statusEl.textContent = text;
        statusEl.style.color = color || '#8a94a6';
    }

    async function loadData(force) {
        const livePlanId = getLivePlanId();
        if (!livePlanId) { setStatus('未找到 livePlanId', '#c0392b'); return false; }
        if (loading) return false;
        if (!force && loaded && loadedForPlanId === livePlanId) return true;

        loading = true;
        if (force) { loaded = false; loadedForPlanId = null; }
        allUsers = [];
        allTotal = 0;
        fetchedCount = 0;

        if (resultEl) resultEl.style.display = 'none';
        setStatus(`加载中… 0 / ${MAX_RECORDS}`);

        try {
            const result = await fetchAllUsers(livePlanId, (got, tot) => {
                setStatus(`加载中… ${got} / ${tot}`);
            });
            allUsers = result.users;
            allTotal = result.total;
            fetchedCount = result.fetched;
            loaded = true;
            loadedForPlanId = livePlanId;

            let statusText;
            if (allTotal > MAX_RECORDS) {
                statusText = `数据已就绪：已取前 ${fetchedCount} 条（全量 ${allTotal} 条，按 GMV 倒序，接口上限 ${MAX_RECORDS} 条）`;
            } else {
                statusText = `数据已就绪（共 ${fetchedCount} 条，按 GMV 倒序）`;
            }
            setStatus(statusText, '#22a06b');
            if (refreshBtn) refreshBtn.style.display = 'inline-block';
            return true;
        } catch (err) {
            console.error('[直播统计] 加载失败：', err);
            setStatus('加载失败：' + err.message, '#c0392b');
            return false;
        } finally {
            loading = false;
        }
    }

    async function triggerStats() {
        const kw = String(inputEl.value || '').trim();
        if (!kw) {
            setStatus('请输入 shareUserName', '#a06b00');
            inputEl.focus();
            return;
        }
        if (!loaded) {
            const ok = await loadData(false);
            if (!ok) return;
        }
        doStats();
    }

    function doStats() {
        if (!loaded) { setStatus('数据未就绪，请稍候或点刷新', '#a06b00'); return; }
        const kw = String(inputEl.value || '').trim();
        if (!kw) { setStatus('请输入 shareUserName', '#a06b00'); return; }
        const { count, gmvSum } = calcStats(kw);
        resultEl.style.display = 'block';
        countEl.textContent = count;
        gmvEl.textContent = '¥' + gmvSum.toFixed(2);

        let statusText;
        if (allTotal > MAX_RECORDS) {
            statusText = `统计完成（范围：前 ${fetchedCount} 条 / 全量 ${allTotal} 条，按 GMV 倒序）`;
        } else {
            statusText = `统计完成（数据源 ${fetchedCount} 条）`;
        }
        setStatus(statusText, '#22a06b');
    }

    function init() {
        if (location.pathname.indexOf('/v4/live/manage/detail') === -1) return;
        if (!getLivePlanId()) return;
        if (!document.body) { setTimeout(init, 100); return; }

        buildUI();

        let lastUrl = location.href;
        setInterval(() => {
            if (location.href !== lastUrl) {
                lastUrl = location.href;
                const lp = getLivePlanId();
                if (lp && loadedForPlanId && loadedForPlanId !== lp) {
                    loaded = false;
                    loadedForPlanId = null;
                    allUsers = [];
                    allTotal = 0;
                    fetchedCount = 0;
                    if (refreshBtn) refreshBtn.style.display = 'none';
                    setStatus('直播已切换，请重新输入 shareUserName 后点击统计');
                    if (resultEl) resultEl.style.display = 'none';
                }
            }
        }, 1500);

        console.log('[直播统计 v1.3.1] 已启动（含权限校验），livePlanId=' + getLivePlanId());
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();