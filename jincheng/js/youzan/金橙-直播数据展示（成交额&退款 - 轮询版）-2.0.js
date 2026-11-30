// ==UserScript==
// @name         金橙-直播数据展示（成交额&退款 - 轮询版）
// @namespace    http://tampermonkey.net/
// @version      2.0
// @description  在直播列表页展示每个直播的成交额和退款金额，每分钟自动刷新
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
    // 存储所有已处理行的数据容器引用，以便轮询时更新
    const rowDataMap = new Map(); // key: livePlanId, value: { statDiv, row }

    // ---------- 工具函数 ----------
    function getLivePlanId(link) {
        const href = link.getAttribute('href');
        if (!href) return null;
        const match = href.match(/livePlanId=([^&]+)/);
        return match ? match[1] : null;
    }

    function fetchLiveStats(livePlanId) {
        return new Promise((resolve, reject) => {
            const url = `https://www.youzan.com/v4/live/api/dashboard/liveTotalStat.json?livePlanId=${livePlanId}`;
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

    // ---------- 更新单个数据显示 ----------
    /**
    function updateStatDisplay(statDiv, data) {
        let gmv = data.gmv || 0;
        let refund = data.refundOrderGmv || 0;
        let gmvYuan = (gmv / 100).toFixed(2);
        let refundYuan = (refund / 100).toFixed(2);

        // statDiv.innerHTML = `
        //    <span style="color: red; margin-right: 12px;">成交：¥${gmvYuan}</span>
        //    <span style="color: green;">退款：¥${refundYuan}</span>
        //`;
         statDiv.innerHTML = `
            <span style="color: red; margin-right: 12px;">成交</span><span style="color: green;">退款</span><br\>
            <span style="color: red; margin-right: 12px;">¥${gmvYuan}</span><span style="color: green;">¥${refundYuan}</span>
        `;
    }*/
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

    // ---------- 处理单行（创建或更新） ----------
    function processRow(row) {
        // 避免重复处理同一行
        if (row.dataset.processed === 'true') {
            // 如果已经处理过，但可能数据容器丢失？这里不处理，由轮询统一刷新
            return;
        }

        const titleDiv = row.querySelector('div.fmJV_');
        if (!titleDiv) return;
        const link = titleDiv.querySelector('a.RFagL');
        if (!link) return;

        const livePlanId = getLivePlanId(link);
        if (!livePlanId) return;

        // 标记已处理
        row.dataset.processed = 'true';

        // 检查是否已存在数据容器（可能之前由其他方式创建，但一般不会）
        let statDiv = titleDiv.querySelector('.live-stat-container');
        if (!statDiv) {
            // 创建数据容器，并添加到标题右侧（flex 布局）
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
            // 将标题区域设为 flex 布局，使数据在标题右侧
            titleDiv.style.display = 'flex';
            titleDiv.style.alignItems = 'center';
            titleDiv.style.flexWrap = 'nowrap';
            // 将 a 标签和数据放在同一行
            titleDiv.appendChild(statDiv);
        }

        // 保存引用以便轮询更新
        rowDataMap.set(livePlanId, { statDiv, row });

        // 加入请求队列（首次加载）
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

    // ---------- 轮询刷新所有数据 ----------
    function refreshAllData() {
        // 遍历 rowDataMap，重新请求每个直播的最新数据
        for (let [livePlanId, { statDiv, row }] of rowDataMap) {
            // 如果行已被移除（DOM 中不存在），则从 map 中删除
            if (!document.body.contains(row)) {
                rowDataMap.delete(livePlanId);
                continue;
            }
            // 重新请求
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
    }

    // ---------- 处理所有当前行 ----------
    function processAllRows() {
        const rows = document.querySelectorAll('tr.zent-grid-tr');
        rows.forEach(row => processRow(row));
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
                setTimeout(processAllRows, 300);
            }
        });
        mutationObserver.observe(document.body, { childList: true, subtree: true });
    }

    // ---------- 启动轮询 ----------
    function startPolling() {
        if (pollingTimer) clearInterval(pollingTimer);
        pollingTimer = setInterval(refreshAllData, POLL_INTERVAL);
    }

    // ---------- 停止轮询（清理资源） ----------
    function stopPolling() {
        if (pollingTimer) {
            clearInterval(pollingTimer);
            pollingTimer = null;
        }
        if (mutationObserver) {
            mutationObserver.disconnect();
            mutationObserver = null;
        }
    }

    // ---------- 初始化 ----------
    function init() {
        // 重置状态（防止重复初始化）
        stopPolling();
        rowDataMap.clear();
        // 清除所有行的 processed 标记，以便重新处理
        document.querySelectorAll('tr.zent-grid-tr').forEach(row => {
            delete row.dataset.processed;
        });

        processAllRows();
        observeNewRows();
        startPolling();
    }

    // 页面加载时执行
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }

    // ---------- 可选：页面卸载时清理 ----------
    window.addEventListener('beforeunload', function() {
        stopPolling();
    });

})();