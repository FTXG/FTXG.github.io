// ==UserScript==
// @name         金橙-直播数据展示（成交额&退款 - 轮询版）
// @namespace    http://tampermonkey.net/
// @version      2.2
// @description  单行成交/退款轮询 + 头部月度汇总（按开播时间筛当月全部直播，自动翻页）
// @author       You
// @match        https://www.youzan.com/v4/live/manage/list*
// @icon         https://www.google.com/s2/favicons?sz=64&domain=youzan.com
// @grant        none
// ==/UserScript==

(function() {
    'use strict';

    // ---------- 配置 ----------
    const CONCURRENCY = 5;
    const POLL_INTERVAL = 60000;

    // 列表接口每页条数（可调大以减少翻页次数，但注意接口上限，通常 20~100）
    const PLAN_PAGE_SIZE = 50;
    // 列表接口最多翻多少页，防止死循环
    const MAX_PLAN_PAGES = 200;

    // ---------- 状态 ----------
    let activeRequests = 0;
    const requestQueue = [];
    let pollingTimer = null;
    const rowDataMap = new Map(); // livePlanId -> { statDiv, row }

    let monthlySummaryDiv = null;
    let monthPicker = null;
    let currentMonth = getCurrentMonth();
    let summaryRefreshing = false;
    let summaryRefreshTimer = null;

    // ---------- 工具函数 ----------
    function getCurrentMonth() {
        const now = new Date();
        return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    }

    /**
     * 返回某月的首尾日期字符串。
     * 默认格式：yyyy-MM-01 00:00:00 ~ yyyy-MM-last 23:59:59
     * 如果 pageLivePlan 接口只接受日期（yyyy-MM-dd），把 suffix 去掉即可。
     */
    function getMonthRangeForPlan(monthStr) {
        const [year, month] = monthStr.split('-').map(Number);
        const mm = String(month).padStart(2, '0');
        const lastDay = new Date(year, month, 0).getDate();
        return {
            // 如果接口报日期格式错误，可把 " 00:00:00" / " 23:59:59" 去掉
            start: `${year}-${mm}-01 00:00:00`,
            end: `${year}-${mm}-${String(lastDay).padStart(2, '0')} 23:59:59`
        };
    }

    function getLivePlanId(link) {
        const href = link.getAttribute('href');
        if (!href) return null;
        const match = href.match(/livePlanId=([^&]+)/);
        return match ? match[1] : null;
    }

    // 从有赞分页返回结构中稳健地取出数组和总数
    function extractList(data) {
        if (!data) return [];
        if (Array.isArray(data)) return data;
        return data.list || data.records || data.items || data.content || data.dataList || [];
    }

    function extractTotal(data) {
        if (!data || Array.isArray(data)) return null;
        return data.total ?? data.totalCount ?? data.totalNum ?? data.totalSize ?? null;
    }

    // 从单条直播计划中取 livePlanId（字段名可能不同，做兼容）
    function extractLivePlanId(item) {
        if (!item) return null;
        return item.livePlanId ?? item.live_plan_id ?? item.planId ?? item.id ?? null;
    }

    // ---------- 单行统计接口（不再传月份参数）----------
    function fetchLiveStats(livePlanId) {
        return new Promise((resolve, reject) => {
            const url = `https://www.youzan.com/v4/live/api/dashboard/liveTotalStat.json?livePlanId=${encodeURIComponent(livePlanId)}`;
            fetch(url, {
                credentials: 'include',
                headers: { 'Accept': 'application/json' }
            })
                .then(response => {
                    if (!response.ok) throw new Error('请求失败');
                    return response.json();
                })
                .then(json => {
                    if (json.code === 0 && json.data) {
                        resolve(json.data);
                    } else {
                        reject(new Error('接口返回错误：' + json.msg));
                    }
                })
                .catch(reject);
        });
    }

    // ---------- 列表分页接口：按开播时间筛当月直播 ----------
    function fetchLivePlanPage(page, pageSize, monthStr) {
        return new Promise((resolve, reject) => {
            const { start, end } = getMonthRangeForPlan(monthStr);
            const params = new URLSearchParams({
                page: String(page),
                pageSize: String(pageSize),
                title: '',
                status: '',
                liveMode: '',
                tryPlay: '',
                groupId: '',
                realStartTimeStart: start,
                realStartTimeEnd: end
            });
            const url = `https://www.youzan.com/v4/live/api/manage/pageLivePlan.json?${params.toString()}`;
            fetch(url, {
                credentials: 'include',
                headers: { 'Accept': 'application/json' }
            })
                .then(response => {
                    if (!response.ok) throw new Error('列表请求失败');
                    return response.json();
                })
                .then(json => {
                    if (json.code === 0 && json.data) {
                        resolve(json.data);
                    } else {
                        reject(new Error('列表接口返回错误：' + json.msg));
                    }
                })
                .catch(reject);
        });
    }

    /**
     * 翻页获取某月所有直播的 livePlanId。
     * 策略：优先用 total 判断是否翻完；拿不到 total 时，用“本页条数 < pageSize”判断结束。
     */
    async function fetchAllLivePlanIdsForMonth(monthStr) {
        const ids = [];
        const seen = new Set();
        let page = 1;
        let total = null;

        while (page <= MAX_PLAN_PAGES) {
            let data;
            try {
                data = await fetchLivePlanPage(page, PLAN_PAGE_SIZE, monthStr);
            } catch (err) {
                console.warn(`拉取直播列表第 ${page} 页失败:`, err);
                break;
            }

            const list = extractList(data);
            if (total === null) {
                total = extractTotal(data);
            }

            for (const item of list) {
                const id = extractLivePlanId(item);
                if (id != null && !seen.has(id)) {
                    seen.add(id);
                    ids.push(id);
                }
            }

            // 没有数据了
            if (list.length === 0) break;

            // 如果知道总数，判断是否已经拉完
            if (total != null && ids.length >= total) break;

            // 如果不知道总数，本页不足一页说明是最后一页
            if (total == null && list.length < PLAN_PAGE_SIZE) break;

            page++;
        }

        return ids;
    }

    // 并发执行工具
    function runWithConcurrency(tasks, concurrency) {
        return new Promise((resolve) => {
            if (tasks.length === 0) { resolve(); return; }
            let index = 0;
            let active = 0;
            let completed = 0;

            function runNext() {
                if (completed >= tasks.length) { resolve(); return; }
                while (active < concurrency && index < tasks.length) {
                    const task = tasks[index++];
                    active++;
                    Promise.resolve()
                        .then(task)
                        .catch(() => {})
                        .finally(() => {
                            active--;
                            completed++;
                            runNext();
                        });
                }
            }
            runNext();
        });
    }

    // ---------- 单行展示 ----------
    function updateStatDisplay(statDiv, data) {
        const gmv = data.gmv || 0;
        const refund = data.refundOrderGmv || 0;
        const gmvYuan = (gmv / 100).toFixed(2);
        const refundYuan = (refund / 100).toFixed(2);

        statDiv.innerHTML = `
        <div style="display: flex; justify-content: space-around; width: 100%;">
            <div style="text-align: center;">
                <div style="color: red; font-weight: bold;">成交</div>
                <div style="color: red;">¥${gmvYuan}</div>
            </div>
            <div style="text-align: center;">
                <div style="color: green; font-weight: bold;">退款</div>
                <div style="color: green;">¥${refundYuan}</div>
            </div>
        </div>
    `;
    }

    function processRow(row) {
        if (row.dataset.processed === 'true') return;

        const titleDiv = row.querySelector('div.fmJV_');
        if (!titleDiv) return;
        const link = titleDiv.querySelector('a.RFagL');
        if (!link) return;

        const livePlanId = getLivePlanId(link);
        if (!livePlanId) return;

        row.dataset.processed = 'true';

        let statDiv = titleDiv.querySelector('.live-stat-container');
        if (!statDiv) {
            statDiv = document.createElement('span');
            statDiv.className = 'live-stat-container';
            statDiv.style.cssText = `
                display: inline-block;
                font-size: 12px;
                color: #333;
                margin-left: 16px;
                white-space: nowrap;
                overflow: visible;
            `;
            statDiv.textContent = '加载中...';
            titleDiv.style.display = 'flex';
            titleDiv.style.alignItems = 'center';
            titleDiv.style.flexWrap = 'nowrap';
            titleDiv.appendChild(statDiv);
        }

        rowDataMap.set(livePlanId, { statDiv, row });
        enqueueRequest(livePlanId, statDiv);
    }

    // ---------- 单行请求队列 ----------
    function enqueueRequest(livePlanId, statDiv) {
        requestQueue.push({ livePlanId, statDiv });
        processQueue();
    }

    function processQueue() {
        if (activeRequests >= CONCURRENCY || requestQueue.length === 0) return;
        activeRequests++;
        const { livePlanId, statDiv } = requestQueue.shift();

        fetchLiveStats(livePlanId)
            .then(data => updateStatDisplay(statDiv, data))
            .catch(err => {
                console.warn(`获取直播 ${livePlanId} 数据失败:`, err);
                statDiv.textContent = '数据加载失败';
                statDiv.style.color = '#999';
            })
            .finally(() => {
                activeRequests--;
                processQueue();
            });

        if (activeRequests < CONCURRENCY) processQueue();
    }

    // ---------- 月度汇总 UI ----------
    function insertMonthlyUI() {
        const header = document.querySelector('div.hufnd');
        if (!header) return false;
        if (header.querySelector('.live-monthly-summary-wrap')) return true;

        const wrap = document.createElement('div');
        wrap.className = 'live-monthly-summary-wrap';
        wrap.style.cssText = `
            display: inline-flex;
            align-items: center;
            margin-left: 16px;
            padding: 0 8px;
            height: 32px;
            background: #fff;
            border: 1px solid #e8e8e8;
            border-radius: 4px;
            font-size: 12px;
            white-space: nowrap;
            vertical-align: middle;
        `;

        const label = document.createElement('span');
        label.textContent = '月度汇总';
        label.style.cssText = 'color:#666; margin-right:8px;';

        const picker = document.createElement('input');
        picker.type = 'month';
        picker.value = currentMonth;
        picker.className = 'live-month-picker';
        picker.style.cssText = `
            padding: 2px 4px;
            border: 1px solid #d9d9d9;
            border-radius: 3px;
            font-size: 12px;
            margin-right: 12px;
            height: 24px;
        `;

        const summary = document.createElement('span');
        summary.className = 'live-monthly-summary';
        summary.textContent = '加载中...';
        summary.style.cssText = 'font-size: 13px;';

        picker.addEventListener('change', () => {
            currentMonth = picker.value || getCurrentMonth();
            refreshMonthlySummary();
        });

        wrap.appendChild(label);
        wrap.appendChild(picker);
        wrap.appendChild(summary);
        header.appendChild(wrap);

        monthPicker = picker;
        monthlySummaryDiv = summary;

        scheduleSummaryRefresh(500);
        return true;
    }

    function scheduleSummaryRefresh(delay = 1500) {
        if (summaryRefreshTimer) clearTimeout(summaryRefreshTimer);
        summaryRefreshTimer = setTimeout(() => {
            summaryRefreshTimer = null;
            refreshMonthlySummary();
        }, delay);
    }

    async function refreshMonthlySummary() {
        if (!monthlySummaryDiv) return;
        if (summaryRefreshing) return;

        summaryRefreshing = true;
        monthlySummaryDiv.innerHTML = '<span style="color:#999;">汇总中...</span>';

        let totalGmv = 0;
        let totalRefund = 0;
        let failCount = 0;

        try {
            // 1. 通过列表接口翻页拿到当月全部直播 ID
            const ids = await fetchAllLivePlanIdsForMonth(currentMonth);

            if (ids.length === 0) {
                monthlySummaryDiv.innerHTML = '<span style="color:#999;">当月暂无直播</span>';
                summaryRefreshing = false;
                return;
            }

            // 2. 逐个直播调用统计接口并累加
            const tasks = ids.map(id => () =>
                fetchLiveStats(id)
                    .then(data => {
                        totalGmv += (data.gmv || 0);
                        totalRefund += (data.refundOrderGmv || 0);
                    })
                    .catch(err => {
                        console.warn(`月度汇总直播 ${id} 失败:`, err);
                        failCount++;
                    })
            );

            await runWithConcurrency(tasks, CONCURRENCY);

            const formatMoney = num => Number(num).toLocaleString('zh-CN', {
                minimumFractionDigits: 2,
                maximumFractionDigits: 2
            });

            monthlySummaryDiv.innerHTML = `
                <span style="color: #666; font-size: 12px;">${currentMonth}：</span>
                <span style="color: red; font-weight: bold;">成交 ¥${formatMoney(totalGmv / 100)}</span>
                <span style="color: green; font-weight: bold; margin-left: 8px;">退款 ¥${formatMoney(totalRefund / 100)}</span>
                ${failCount > 0 ? `<span style="color: #999; margin-left: 4px;">(${failCount}个失败)</span>` : ''}
            `;
        } catch (err) {
            console.warn('月度汇总异常:', err);
            monthlySummaryDiv.innerHTML = '<span style="color:#999;">汇总失败</span>';
        } finally {
            summaryRefreshing = false;
        }
    }

    // ---------- 轮询 ----------
    function refreshAllData() {
        for (let [livePlanId, { statDiv, row }] of rowDataMap) {
            if (!document.body.contains(row)) {
                rowDataMap.delete(livePlanId);
                continue;
            }
            fetchLiveStats(livePlanId)
                .then(data => updateStatDisplay(statDiv, data))
                .catch(err => {
                    console.warn(`轮询更新直播 ${livePlanId} 失败:`, err);
                    statDiv.textContent = '更新失败';
                    statDiv.style.color = '#999';
                });
        }
        refreshMonthlySummary();
    }

    function processAllRows() {
        document.querySelectorAll('tr.zent-grid-tr').forEach(row => processRow(row));
        scheduleSummaryRefresh();
    }

    // ---------- 动态行监听 ----------
    let mutationObserver = null;

    function observeNewRows() {
        if (mutationObserver) return;
        mutationObserver = new MutationObserver((mutations) => {
            let hasNewRow = false;
            for (const mutation of mutations) {
                if (mutation.type !== 'childList') continue;
                for (const node of mutation.addedNodes) {
                    if (node.nodeType !== 1) continue;
                    if (node.matches && node.matches('tr.zent-grid-tr')) {
                        hasNewRow = true;
                        break;
                    }
                    if (node.querySelector && node.querySelector('tr.zent-grid-tr')) {
                        hasNewRow = true;
                        break;
                    }
                }
                if (hasNewRow) break;
            }
            if (hasNewRow) {
                setTimeout(() => {
                    insertMonthlyUI();
                    processAllRows();
                }, 300);
            }
        });
        mutationObserver.observe(document.body, { childList: true, subtree: true });
    }

    function startPolling() {
        if (pollingTimer) clearInterval(pollingTimer);
        pollingTimer = setInterval(refreshAllData, POLL_INTERVAL);
    }

    function stopPolling() {
        if (pollingTimer) { clearInterval(pollingTimer); pollingTimer = null; }
        if (mutationObserver) { mutationObserver.disconnect(); mutationObserver = null; }
        if (summaryRefreshTimer) { clearTimeout(summaryRefreshTimer); summaryRefreshTimer = null; }
    }

    function init() {
        stopPolling();
        rowDataMap.clear();
        document.querySelectorAll('tr.zent-grid-tr').forEach(row => delete row.dataset.processed);

        if (!insertMonthlyUI()) {
            let tries = 0;
            const timer = setInterval(() => {
                if (insertMonthlyUI() || ++tries > 20) clearInterval(timer);
            }, 500);
        }

        processAllRows();
        observeNewRows();
        startPolling();
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }

    window.addEventListener('beforeunload', stopPolling);

})();