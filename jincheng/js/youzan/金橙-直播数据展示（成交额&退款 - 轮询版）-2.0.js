// ==UserScript==
// @name         金橙-直播数据展示（成交额&退款 - 轮询版）
// @namespace    http://tampermonkey.net/
// @version      2.1
// @description  在直播列表页展示每个直播的成交额和退款金额，每分钟自动刷新；新增头部月度汇总选择器
// @author       You
// @match        https://www.youzan.com/v4/live/manage/list*
// @icon         https://www.google.com/s2/favicons?sz=64&domain=youzan.com
// @grant        none
// ==/UserScript==

(function() {
    'use strict';

    // ---------- 配置 ----------
    const CONCURRENCY = 5;          // 并发请求数
    const POLL_INTERVAL = 60000;    // 轮询间隔（毫秒），60秒

    // ---------- 状态 ----------
    let activeRequests = 0;
    const requestQueue = [];
    let pollingTimer = null;
    const rowDataMap = new Map(); // key: livePlanId, value: { statDiv, row }

    // ---------- 月度汇总状态 ----------
    let monthlySummaryDiv = null;   // 汇总展示 DOM
    let monthPicker = null;         // 月份选择器 DOM
    let currentMonth = getCurrentMonth();
    let summaryRefreshing = false;  // 防止汇总并发
    let summaryRefreshTimer = null; // 延迟刷新定时器

    // ---------- 工具函数 ----------
    function getCurrentMonth() {
        const now = new Date();
        return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    }

    // 计算某月的起止日期（YYYY-MM-DD）
    function getMonthRange(monthStr) {
        const [year, month] = monthStr.split('-').map(Number);
        const start = `${year}-${String(month).padStart(2, '0')}-01`;
        const lastDay = new Date(year, month, 0).getDate();
        const end = `${year}-${String(month).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
        return { start, end };
    }

    function getLivePlanId(link) {
        const href = link.getAttribute('href');
        if (!href) return null;
        const match = href.match(/livePlanId=([^&]+)/);
        return match ? match[1] : null;
    }

    /**
     * 获取单个直播统计
     * @param {string} livePlanId
     * @param {string} [monthStr] 可选，'YYYY-MM'，传入后会附加 startDate/endDate 参数
     */
    function fetchLiveStats(livePlanId, monthStr) {
        return new Promise((resolve, reject) => {
            let url = `https://www.youzan.com/v4/live/api/dashboard/liveTotalStat.json?livePlanId=${livePlanId}`;
            if (monthStr) {
                const { start, end } = getMonthRange(monthStr);
                // 注意：此处参数名 startDate/endDate 为假设，如接口实际使用其他参数名请自行调整
                url += `&startDate=${start}&endDate=${end}`;
            }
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

    // 简单并发控制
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

    // ---------- 更新单行数据显示 ----------
    function updateStatDisplay(statDiv, data) {
        let gmv = data.gmv || 0;
        let refund = data.refundOrderGmv || 0;
        let gmvYuan = (gmv / 100).toFixed(2);
        let refundYuan = (refund / 100).toFixed(2);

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

    // ---------- 处理单行 ----------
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

    // ---------- 队列管理 ----------
    function enqueueRequest(livePlanId, statDiv) {
        requestQueue.push({ livePlanId, statDiv });
        processQueue();
    }

    function processQueue() {
        if (activeRequests >= CONCURRENCY || requestQueue.length === 0) return;
        activeRequests++;
        const { livePlanId, statDiv } = requestQueue.shift();

        fetchLiveStats(livePlanId)
            .then(data => {
                updateStatDisplay(statDiv, data);
            })
            .catch(err => {
                console.warn(`获取直播 ${livePlanId} 数据失败:`, err);
                statDiv.textContent = '数据加载失败';
                statDiv.style.color = '#999';
            })
            .finally(() => {
                activeRequests--;
                processQueue();
            });

        if (activeRequests < CONCURRENCY) {
            processQueue();
        }
    }

    // ---------- 月度汇总 UI ----------
    function insertMonthlyUI() {
        const header = document.querySelector('div.hufnd');
        if (!header) return false;
        if (header.querySelector('.live-monthly-summary-wrap')) return true; // 已存在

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

        // 头部插入后触发一次汇总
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

        // 收集当前页面中仍在 DOM 的直播 ID
        const ids = [];
        for (const [id, { row }] of rowDataMap) {
            if (document.body.contains(row)) {
                ids.push(id);
            }
        }

        if (ids.length === 0) {
            monthlySummaryDiv.innerHTML = '<span style="color:#999;">暂无直播数据</span>';
            return;
        }

        summaryRefreshing = true;
        monthlySummaryDiv.innerHTML = '<span style="color:#999;">汇总中...</span>';

        let totalGmv = 0;
        let totalRefund = 0;
        let failCount = 0;

        const tasks = ids.map(id => () => fetchLiveStats(id, currentMonth)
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

        summaryRefreshing = false;

        const gmvYuan = totalGmv / 100;
        const refundYuan = totalRefund / 100;

        const formatMoney = (num) => Number(num).toLocaleString('zh-CN', {
            minimumFractionDigits: 2,
            maximumFractionDigits: 2
        });

        monthlySummaryDiv.innerHTML = `
            <span style="color: #666; font-size: 12px;">${currentMonth}：</span>
            <span style="color: red; font-weight: bold;">成交 ¥${formatMoney(gmvYuan)}</span>
            <span style="color: green; font-weight: bold; margin-left: 8px;">退款 ¥${formatMoney(refundYuan)}</span>
            ${failCount > 0 ? `<span style="color: #999; margin-left: 4px;">(${failCount}个失败)</span>` : ''}
        `;
    }

    // ---------- 轮询刷新 ----------
    function refreshAllData() {
        for (let [livePlanId, { statDiv, row }] of rowDataMap) {
            if (!document.body.contains(row)) {
                rowDataMap.delete(livePlanId);
                continue;
            }
            fetchLiveStats(livePlanId)
                .then(data => {
                    updateStatDisplay(statDiv, data);
                })
                .catch(err => {
                    console.warn(`轮询更新直播 ${livePlanId} 失败:`, err);
                    statDiv.textContent = '更新失败';
                    statDiv.style.color = '#999';
                });
        }

        // 同步刷新月度汇总
        refreshMonthlySummary();
    }

    // ---------- 处理所有当前行 ----------
    function processAllRows() {
        const rows = document.querySelectorAll('tr.zent-grid-tr');
        rows.forEach(row => processRow(row));
        scheduleSummaryRefresh();
    }

    // ---------- 监听动态新增的行 ----------
    let mutationObserver = null;

    function observeNewRows() {
        if (mutationObserver) return;
        mutationObserver = new MutationObserver((mutations) => {
            let hasNewRow = false;
            for (let mutation of mutations) {
                if (mutation.type === 'childList') {
                    for (let node of mutation.addedNodes) {
                        if (node.nodeType === 1) {
                            if (node.matches && node.matches('tr.zent-grid-tr')) {
                                hasNewRow = true;
                                break;
                            }
                            if (node.querySelector && node.querySelector('tr.zent-grid-tr')) {
                                hasNewRow = true;
                                break;
                            }
                        }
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

    // ---------- 启动轮询 ----------
    function startPolling() {
        if (pollingTimer) clearInterval(pollingTimer);
        pollingTimer = setInterval(refreshAllData, POLL_INTERVAL);
    }

    // ---------- 停止轮询 ----------
    function stopPolling() {
        if (pollingTimer) {
            clearInterval(pollingTimer);
            pollingTimer = null;
        }
        if (mutationObserver) {
            mutationObserver.disconnect();
            mutationObserver = null;
        }
        if (summaryRefreshTimer) {
            clearTimeout(summaryRefreshTimer);
            summaryRefreshTimer = null;
        }
    }

    // ---------- 初始化 ----------
    function init() {
        stopPolling();
        rowDataMap.clear();
        document.querySelectorAll('tr.zent-grid-tr').forEach(row => {
            delete row.dataset.processed;
        });

        // 插入月度汇总 UI（头部可能尚未渲染，失败时重试）
        if (!insertMonthlyUI()) {
            let tries = 0;
            const timer = setInterval(() => {
                if (insertMonthlyUI() || ++tries > 20) {
                    clearInterval(timer);
                }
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

    window.addEventListener('beforeunload', function() {
        stopPolling();
    });

})();