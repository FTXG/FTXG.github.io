// ==UserScript==
// @name         金橙-订单信息提取助手（含退货单号 + 商品数量独立行）
// @namespace    http://tampermonkey.net/
// @version      1.8
// @description  提取订单编号、运单号、商品名称、商品总数量、收货人信息、退货单号（异步请求）
// @author       You
// @match        https://www.youzan.com/v4/trade/order/detail?orderNo=*
// @icon         https://www.google.com/s2/favicons?sz=64&domain=youzan.com
// @grant        GM_setClipboard
// ==/UserScript==

(function() {
    'use strict';

    // ---------- 工具函数 ----------

    function getOrderNumber() {
        const area = document.querySelector('div.basic-state-area');
        if (!area) return null;
        const spans = area.querySelectorAll('span');
        for (let span of spans) {
            const text = span.textContent.trim();
            if (text.includes('订单编号')) {
                const match = text.match(/订单编号[：:]\s*(\S+)/) || text.match(/订单编号\s+(\S+)/);
                if (match) return match[1];
                const parts = text.split(/订单编号[：:]\s*/);
                if (parts.length > 1) return parts[1].trim();
                return null;
            }
        }
        return null;
    }

    function getTrackingNumber() {
        const expressArea = document.querySelector('div.order-express-area');
        if (!expressArea) return null;
        const items = expressArea.querySelectorAll('div.n28hV');
        for (let item of items) {
            const label = item.querySelector('label.u_Qtl');
            if (label && label.textContent.trim() === '运单号：') {
                const valueDiv = item.querySelector('div.CazNK');
                if (!valueDiv) continue;
                const innerDiv = valueDiv.querySelector('div');
                let text = innerDiv ? innerDiv.textContent.trim() : valueDiv.textContent.trim();
                text = text.replace(/复制/g, '').trim();
                return text || null;
            }
        }
        return null;
    }

    // 获取商品信息：名称 + 数量（提取数字）
    function getProductInfos() {
        const area = document.querySelector('div.goods-info-area');
        if (!area) return [];
        const table = area.querySelector('table.zent-grid-table');
        if (!table) return [];
        const tbody = table.querySelector('tbody');
        if (!tbody) return [];
        const rows = tbody.querySelectorAll('tr.zent-grid-tr');
        const products = [];
        rows.forEach(row => {
            const firstTd = row.querySelector('td:first-child');
            if (firstTd) {
                const link = firstTd.querySelector('a:first-of-type');
                if (link) {
                    const name = link.textContent.trim();
                    // 提取数量：第二列的 <p> 标签
                    const tdSecond = row.querySelector('td:nth-child(2)');
                    let quantity = 0;
                    if (tdSecond) {
                        const p = tdSecond.querySelector('p');
                        if (p) {
                            const text = p.textContent.trim();
                            const match = text.match(/(\d+)\s*件/);
                            if (match) {
                                quantity = parseInt(match[1], 10);
                            }
                        }
                    }
                    if (name) {
                        products.push({ name, quantity });
                    }
                }
            }
        });
        return products;
    }

    function getReceiverInfo() {
        const items = document.querySelectorAll('li.U1zlB');
        let receiverLi = null;
        for (let li of items) {
            const h1 = li.querySelector('h1.vlMmH');
            if (h1 && h1.textContent.includes('收货人信息')) {
                receiverLi = li;
                break;
            }
        }
        if (!receiverLi) return null;

        const info = {};
        const rows = receiverLi.querySelectorAll('div.nFWlZ');
        rows.forEach(row => {
            const label = row.querySelector('label.bFwZM');
            const valueDiv = row.querySelector('div.bqSY4');
            if (label && valueDiv) {
                const key = label.textContent.replace(/[：:]/g, '').trim();
                const value = valueDiv.textContent.trim();
                if (key && value) info[key] = value;
            }
        });
        return Object.keys(info).length ? info : null;
    }

    // ---------- 异步获取退货单号 ----------
    async function getRefundTrackingNumber() {
        const refundLink = document.querySelector('div.basic-state-area a[href*="/v4/trade/refund/detail?"]');
        if (!refundLink) return null;

        const href = refundLink.getAttribute('href');
        const urlParams = new URLSearchParams(href.split('?')[1]);
        const orderNo = urlParams.get('orderNo');
        const itemId = urlParams.get('itemId');
        if (!orderNo || !itemId) return null;

        const apiUrl = `https://www.youzan.com/v4/trade/refund/detail/fetch.json?orderNo=${orderNo}&itemId=${itemId}`;

        try {
            const response = await fetch(apiUrl, {
                credentials: 'include',
                headers: { 'Accept': 'application/json' }
            });
            if (!response.ok) throw new Error('网络请求失败');
            const result = await response.json();
            if (result.code !== 0 || !result.data) return null;

            const conMessage = result.data.conMessage || [];
            const returnRecord = conMessage.find(item => item.operationType === 'RefundReturnGoods');
            if (returnRecord && returnRecord.messageDetail) {
                const { companyName, logisticsNo } = returnRecord.messageDetail;
                if (companyName && logisticsNo) {
                    return `${companyName} ${logisticsNo}`;
                }
            }
            return null;
        } catch (error) {
            console.warn('获取退货单号失败:', error);
            return null;
        }
    }

    // ---------- 核心信息收集（异步） ----------
    async function collectAllInfo() {
        const info = {};
        const orderNo = getOrderNumber();
        if (orderNo) info['订单编号'] = orderNo;

        const tracking = getTrackingNumber();
        if (tracking) info['运单号'] = tracking;

        // 获取商品信息（名称 + 数量）
        const productInfos = getProductInfos();
        if (productInfos && productInfos.length > 0) {
            // 商品名称用顿号连接
            const names = productInfos.map(p => p.name).filter(Boolean);
            if (names.length > 0) {
                info['商品名称'] = names.join('、');
            }
            // 计算总数量
            let totalQty = 0;
            productInfos.forEach(p => totalQty += p.quantity);
            if (totalQty > 0) {
                info['商品数量'] = `${totalQty}件`;
            }
        }

        const receiver = getReceiverInfo();
        if (receiver) {
            const name = receiver['收货人'] || '';
            const phone = receiver['联系电话'] || '';
            const address = receiver['收货地址'] || '';
            if (address || name || phone) {
                info['收货人信息'] = `${address}, ${name}, ${phone}`;
            }
        }

        // ---- 获取退货单号（异步） ----
        const refundTracking = await getRefundTrackingNumber();
        if (refundTracking) {
            info['退货单号'] = refundTracking;
        }

        return info;
    }

    // ---------- 插入“复制全部”按钮 ----------
    let copyAllInjected = false;

    function injectCopyAllButton() {
        if (copyAllInjected) return;
        const copyBtn = document.querySelector('div.i5zSs button.fake-zent-btn-text.fake-zent-btn.fFnma');
        if (!copyBtn) return;
        if (document.getElementById('custom-copy-all-btn')) return;

        const customBtn = document.createElement('button');
        customBtn.id = 'custom-copy-all-btn';
        customBtn.type = 'button';
        customBtn.className = 'fake-zent-btn-text fake-zent-btn fFnma';
        customBtn.style.cssText = `
            margin-left: 8px;
            background: transparent !important;
            border: none !important;
            padding: 0 !important;
            font-size: inherit !important;
            line-height: inherit !important;
            color: inherit !important;
            cursor: pointer;
        `;
        customBtn.addEventListener('mousedown', function(e) {
            e.preventDefault();
        });
        customBtn.innerHTML = '<span>复制全部</span>';

        copyBtn.parentNode.insertBefore(customBtn, copyBtn.nextSibling);

        customBtn.addEventListener('click', async function(e) {
            e.stopPropagation();
            const origHtml = customBtn.innerHTML;
            customBtn.innerHTML = '<span>⏳ 获取中...</span>';
            customBtn.disabled = true;

            try {
                const info = await collectAllInfo();
                const entries = Object.entries(info);
                if (entries.length === 0) {
                    alert('未获取到任何信息，请稍后重试');
                    return;
                }
                const text = entries.map(([k, v]) => `${k}：${v}`).join('\n');
                if (typeof GM_setClipboard !== 'undefined') {
                    GM_setClipboard(text, 'text');
                } else {
                    await navigator.clipboard.writeText(text);
                }
                customBtn.innerHTML = '<span style="color:green;">✅ 已复制</span>';
                setTimeout(() => { customBtn.innerHTML = origHtml; }, 1500);
            } catch (err) {
                alert('获取或复制失败：' + err.message);
                customBtn.innerHTML = origHtml;
            } finally {
                customBtn.disabled = false;
            }
        });

        copyAllInjected = true;
        if (window._receiverObserver) {
            window._receiverObserver.disconnect();
            window._receiverObserver = null;
        }
    }

    // ---------- 创建悬浮框 ----------
    function createUI() {
        if (document.getElementById('order-extractor-box')) return;

        const container = document.createElement('div');
        container.id = 'order-extractor-box';
        container.style.cssText = `
            position: fixed;
            bottom: 20px;
            right: 20px;
            width: 280px;
            max-height: 400px;
            background: #fff;
            border: 1px solid #ccc;
            border-radius: 8px;
            box-shadow: 0 4px 12px rgba(0,0,0,0.15);
            padding: 12px;
            z-index: 9999;
            font-family: "Microsoft YaHei", sans-serif;
            font-size: 14px;
            color: #333;
            cursor: move;
            display: flex;
            flex-direction: column;
            user-select: none;
            overflow: hidden;
            min-height: 80px;
        `;

        const titleBar = document.createElement('div');
        titleBar.style.cssText = `
            display: flex;
            justify-content: space-between;
            align-items: center;
            padding-bottom: 8px;
            border-bottom: 1px solid #eee;
            cursor: move;
            flex-shrink: 0;
        `;
        titleBar.innerHTML = `
            <span style="font-weight: bold; font-size: 15px;">📦 订单信息</span>
            <button id="close-extractor" style="background:none;border:none;font-size:18px;cursor:pointer;color:#999;">×</button>
        `;
        container.appendChild(titleBar);

        const content = document.createElement('div');
        content.id = 'order-content';
        content.style.cssText = `
            flex: 1;
            overflow-y: auto;
            margin: 8px 0;
            padding: 4px 0;
            max-height: 250px;
            cursor: default;
            word-break: break-all;
            line-height: 1.8;
        `;
        content.innerHTML = '<span style="color:#aaa;">点击下方按钮获取信息</span>';
        container.appendChild(content);

        const btnGroup = document.createElement('div');
        btnGroup.style.cssText = `
            display: flex;
            gap: 8px;
            margin-top: 8px;
            flex-shrink: 0;
            justify-content: flex-end;
        `;
        const btnFetch = document.createElement('button');
        btnFetch.textContent = '🔄 获取订单信息';
        btnFetch.style.cssText = `
            padding: 6px 12px;
            background: #4CAF50;
            color: white;
            border: none;
            border-radius: 4px;
            cursor: pointer;
            font-size: 13px;
            flex: 1;
        `;
        btnFetch.onmouseover = () => btnFetch.style.background = '#45a049';
        btnFetch.onmouseout = () => btnFetch.style.background = '#4CAF50';

        const btnCopy = document.createElement('button');
        btnCopy.textContent = '📋 复制全部';
        btnCopy.style.cssText = `
            padding: 6px 12px;
            background: #2196F3;
            color: white;
            border: none;
            border-radius: 4px;
            cursor: pointer;
            font-size: 13px;
            flex: 1;
        `;
        btnCopy.onmouseover = () => btnCopy.style.background = '#0b7dda';
        btnCopy.onmouseout = () => btnCopy.style.background = '#2196F3';

        btnGroup.appendChild(btnFetch);
        btnGroup.appendChild(btnCopy);
        container.appendChild(btnGroup);
        document.body.appendChild(container);

        document.getElementById('close-extractor').addEventListener('click', function(e) {
            e.stopPropagation();
            container.style.display = 'none';
        });

        // 拖动
        let isDragging = false;
        let offsetX, offsetY;
        container.addEventListener('mousedown', function(e) {
            if (e.target.closest('button')) return;
            isDragging = true;
            const rect = container.getBoundingClientRect();
            offsetX = e.clientX - rect.left;
            offsetY = e.clientY - rect.top;
            container.style.cursor = 'grabbing';
            e.stopPropagation();
        });
        document.addEventListener('mousemove', function(e) {
            if (!isDragging) return;
            let left = e.clientX - offsetX;
            let top = e.clientY - offsetY;
            const winWidth = window.innerWidth;
            const winHeight = window.innerHeight;
            const boxWidth = container.offsetWidth;
            const boxHeight = container.offsetHeight;
            left = Math.max(0, Math.min(left, winWidth - boxWidth));
            top = Math.max(0, Math.min(top, winHeight - boxHeight));
            container.style.left = left + 'px';
            container.style.top = top + 'px';
            container.style.bottom = 'auto';
            container.style.right = 'auto';
        });
        document.addEventListener('mouseup', function() {
            if (isDragging) {
                isDragging = false;
                container.style.cursor = 'move';
            }
        });

        // ---------- 悬浮框交互 ----------
        function updateDisplay(info) {
            const contentDiv = document.getElementById('order-content');
            if (!contentDiv) return;
            const entries = Object.entries(info);
            if (entries.length === 0) {
                contentDiv.innerHTML = '<span style="color:#aaa;">未获取到任何信息</span>';
                container.dataset.infoText = '';
                return;
            }
            let html = '<ul style="margin:0;padding-left:20px;">';
            for (let [key, value] of entries) {
                html += `<li><strong>${key}：</strong>${value}</li>`;
            }
            html += '</ul>';
            contentDiv.innerHTML = html;
            const text = entries.map(([k, v]) => `${k}：${v}`).join('\n');
            container.dataset.infoText = text;
        }

        btnFetch.addEventListener('click', async function() {
            const origHtml = btnFetch.innerHTML;
            btnFetch.innerHTML = '⏳ 加载中...';
            btnFetch.disabled = true;
            try {
                const info = await collectAllInfo();
                updateDisplay(info);
            } catch (err) {
                alert('获取信息失败：' + err.message);
            } finally {
                btnFetch.innerHTML = origHtml;
                btnFetch.disabled = false;
            }
        });

        btnCopy.addEventListener('click', function() {
            const text = container.dataset.infoText;
            if (!text) { alert('请先点击 "获取订单信息"'); return; }
            if (typeof GM_setClipboard !== 'undefined') {
                GM_setClipboard(text, 'text');
                const origHtml = document.getElementById('order-content').innerHTML;
                document.getElementById('order-content').innerHTML = '<span style="color:green;">✅ 已复制</span>';
                setTimeout(() => { document.getElementById('order-content').innerHTML = origHtml; }, 1500);
            } else {
                navigator.clipboard.writeText(text).then(() => {
                    const origHtml = document.getElementById('order-content').innerHTML;
                    document.getElementById('order-content').innerHTML = '<span style="color:green;">✅ 已复制</span>';
                    setTimeout(() => { document.getElementById('order-content').innerHTML = origHtml; }, 1500);
                }).catch(() => {
                    alert('复制失败，请手动复制：\n\n' + text);
                });
            }
        });

        // 自动获取（异步）
        setTimeout(async () => {
            try {
                const info = await collectAllInfo();
                updateDisplay(info);
            } catch (e) {
                // 静默失败
            }
        }, 800);
    }

    // ---------- 初始化 ----------
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', createUI);
    } else {
        createUI();
    }

    // 监听收货人信息区域的复制按钮出现，并插入“复制全部”
    const observer = new MutationObserver(() => {
        if (!copyAllInjected) {
            const copyBtn = document.querySelector('div.i5zSs button.fake-zent-btn-text.fake-zent-btn.fFnma');
            if (copyBtn) {
                injectCopyAllButton();
            }
        }
    });

    const waitForOrderInfo = setInterval(() => {
        const area = document.querySelector('div.order-info-area');
        if (area) {
            clearInterval(waitForOrderInfo);
            observer.observe(area, { childList: true, subtree: true });
            if (!copyAllInjected) {
                const copyBtn = document.querySelector('div.i5zSs button.fake-zent-btn-text.fake-zent-btn.fFnma');
                if (copyBtn) injectCopyAllButton();
            }
        }
    }, 500);

    window._receiverObserver = observer;
})();