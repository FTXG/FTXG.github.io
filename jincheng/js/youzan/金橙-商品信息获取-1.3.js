// ==UserScript==
// @name         金橙-商品信息获取
// @namespace    http://tampermonkey.net/
// @version      1.3
// @description  提取 zent-sortable 中的商品名称和价格，支持动态加载（兼容切换选项卡），复制为制表符分隔格式可直接粘贴到表格
// @author       You
// @match        https://www.youzan.com/v4/live/manage/detail*
// @icon         https://www.google.com/s2/favicons?sz=64&domain=youzan.com
// @grant        GM_setClipboard
// ==/UserScript==

(function() {
    'use strict';

    // ---------- 等待页面稳定，并持续监听目标元素出现 ----------
    let initTimer = setTimeout(() => {
        if (document.querySelector('div.zent-sortable')) {
            createUI();
        } else {
            const observer = new MutationObserver((mutations, obs) => {
                if (document.querySelector('div.zent-sortable')) {
                    obs.disconnect();
                    createUI();
                }
            });
            observer.observe(document.body, { childList: true, subtree: true });
        }
    }, 1000);

    function createUI() {
        if (document.getElementById('product-extractor-box')) return;

        const container = document.createElement('div');
        container.id = 'product-extractor-box';
        container.style.cssText = `
            position: fixed;
            bottom: 20px;
            right: 20px;
            width: 320px;
            max-height: 440px;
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
            <span style="font-weight: bold; font-size: 15px;">🛒 商品提取（含价格）</span>
            <button id="close-extractor" style="background:none;border:none;font-size:18px;cursor:pointer;color:#999;">×</button>
        `;
        container.appendChild(titleBar);

        const content = document.createElement('div');
        content.id = 'product-content';
        content.style.cssText = `
            flex: 1;
            overflow-y: auto;
            margin: 8px 0;
            padding: 4px 0;
            max-height: 280px;
            cursor: default;
            word-break: break-all;
            line-height: 1.6;
        `;
        content.innerHTML = '<span style="color:#aaa;">点击下方按钮获取商品</span>';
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
        btnFetch.textContent = '📦 获取商品';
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
        btnCopy.textContent = '📋 复制到剪贴板';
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

        // ---------- 拖动逻辑 ----------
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

        // ---------- 核心功能：提取序号 / 名称 / 价格 ----------
        function getProducts() {
            const targetDiv = document.querySelector('div.zent-sortable');
            if (!targetDiv) return { error: '未找到目标 div' };

            const items = targetDiv.querySelectorAll('div.PZYky');
            if (!items.length) return { error: '没有商品项' };

            const products = [];
            items.forEach((item, idx) => {
                // 序号
                const idxEl = item.querySelector('div.IN6IQ > div');
                const serial = idxEl ? idxEl.innerText.trim() : String(idx + 1);

                // 名称
                const nameEl = item.querySelector('a.GIZm2');
                const name = nameEl
                    ? nameEl.innerText.trim().replace(/\s+/g, ' ')
                    : '';

                // 价格（去掉右侧的编辑图标 i）
                const priceEl = item.querySelector('div.TZVnR > div');
                let price = '';
                if (priceEl) {
                    const clone = priceEl.cloneNode(true);
                    clone.querySelectorAll('i').forEach(el => el.remove());
                    price = clone.innerText.trim();
                }

                if (name) products.push({ serial, name, price });
            });

            if (!products.length) return { error: '无有效商品' };
            return { data: products };
        }

        function updateContent(result) {
            const contentDiv = document.getElementById('product-content');
            if (!contentDiv) return;

            if (result.error) {
                contentDiv.innerHTML = `<span style="color:#e74c3c;">${result.error}</span>`;
                return;
            }

            const products = result.data;
            if (!products || !products.length) {
                contentDiv.innerHTML = '<span style="color:#aaa;">暂无商品</span>';
                return;
            }

            let html = '<ul style="margin:0;padding-left:18px;">';
            products.forEach(p => {
                html += `<li style="margin-bottom:4px;">
                    <span style="color:#888;">${p.serial}.</span>
                    <span>${p.name}</span>
                    <span style="color:#e74c3c;font-weight:500;margin-left:6px;">${p.price}</span>
                </li>`;
            });
            html += '</ul>';
            contentDiv.innerHTML = html;

            // 制表符分隔，方便粘贴到 Excel / 表格
            const tsvText = products
                .map(p => `${p.serial}.${p.name}\t${p.price}`)  //\t${p.price}
                .join('\n');

            container.dataset.productList = JSON.stringify({
                products,
                tsvText
            });
        }

        btnFetch.addEventListener('click', function() {
            const result = getProducts();
            updateContent(result);
        });

        btnCopy.addEventListener('click', function() {
            const data = container.dataset.productList;
            if (!data) { alert('请先点击 "获取商品"'); return; }

            let parsed;
            try {
                parsed = JSON.parse(data);
            } catch (e) {
                alert('数据格式错误');
                return;
            }

            const textToCopy = parsed.tsvText;
            if (!textToCopy) { alert('没有可复制的内容'); return; }

            const count = parsed.products ? parsed.products.length : 0;

            const showSuccess = () => {
                const origHtml = content.innerHTML;
                content.innerHTML = `<span style="color:green;">✅ 已复制 ${count} 个商品（序号 + 名称 + 价格，制表符分隔）</span>`;
                setTimeout(() => { content.innerHTML = origHtml; }, 2000);
            };

            if (typeof GM_setClipboard !== 'undefined') {
                GM_setClipboard(textToCopy, 'text');
                showSuccess();
            } else {
                navigator.clipboard.writeText(textToCopy).then(showSuccess).catch(() => {
                    alert('复制失败，请手动复制：\n\n' + textToCopy);
                });
            }
        });

        // 自动提取一次（如果当前已有目标）
        const initial = getProducts();
        if (!initial.error) updateContent(initial);

        // 监听 SPA 路由变化（popstate）
        window.addEventListener('popstate', function() {
            setTimeout(() => {
                const result = getProducts();
                if (!result.error) {
                    updateContent(result);
                } else {
                    document.getElementById('product-content').innerHTML =
                        '<span style="color:#aaa;">⏳ 等待商品数据...</span>';
                }
            }, 500);
        });

        // 监听目标区域变化，动态更新
        const targetParent =
            document.querySelector('.zent-sortable')?.parentElement || document.body;
        const observer = new MutationObserver(() => {
            clearTimeout(window._productObserverTimer);
            window._productObserverTimer = setTimeout(() => {
                const result = getProducts();
                if (!result.error) updateContent(result);
            }, 300);
        });
        observer.observe(targetParent, { childList: true, subtree: true });
    }
})();