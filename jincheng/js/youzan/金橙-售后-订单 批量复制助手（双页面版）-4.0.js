// ==UserScript==
// @name         金橙-售后/订单 批量复制助手（双页面版）
// @namespace    http://tampermonkey.net/
// @version      4.0
// @description  售后条目 / 订单条目一键复制完整信息：订单编号、运单号、商品、数量、收货人、退货单号
// @author       You
// @match        https://www.youzan.com/v4/trade/refunds*
// @match        https://www.youzan.com/v4/trade/order/index*
// @icon         https://www.google.com/s2/favicons?sz=64&domain=youzan.com
// @grant        GM_setClipboard
// @grant        unsafeWindow
// ==/UserScript==

(function () {
    'use strict';

    const pageWindow = (typeof unsafeWindow !== 'undefined') ? unsafeWindow : window;

    const isOrderListPage = () => /\/v4\/trade\/order\/index/.test(location.pathname);
    const ENTRY_SELECTOR  = isOrderListPage() ? 'div.list-item' : 'div.sBtFT';

    const sleep = ms => new Promise(r => setTimeout(r, ms));

    /* ==================== csrf_token ==================== */
    function getCsrfToken() {
        try {
            if (pageWindow && pageWindow._global && pageWindow._global.csrf_token) return pageWindow._global.csrf_token;
        } catch (e) {}
        try {
            if (window._global && window._global.csrf_token) return window._global.csrf_token;
        } catch (e) {}
        return null;
    }

    async function waitForCsrf(timeout = 5000) {
        const start = Date.now();
        while (Date.now() - start < timeout) {
            const t = getCsrfToken();
            if (t) return t;
            await sleep(200);
        }
        return '';
    }

    /* ==================== 从条目提取字段 ==================== */
    function getOrderNoFromEntry(entry) {
        // 订单列表：.order-no 里写着“订单号：E...”
        const noDiv = entry.querySelector('.order-no');
        if (noDiv) {
            const m = (noDiv.textContent || '').match(/订单(?:编号|号)[：:]\s*([A-Za-z0-9]+)/);
            if (m) return m[1];
        }
        // 兜底：链接里的 orderNo
        const orderLink = entry.querySelector('a[href*="/v4/trade/order/detail?orderNo="]');
        if (orderLink) {
            const href = orderLink.getAttribute('href') || '';
            const m = href.match(/orderNo=([A-Za-z0-9]+)/);
            if (m) return m[1];
        }
        // 售后列表：文本里的“订单编号：E...”
        const m2 = (entry.textContent || '').match(/订单(?:编号|号)[：:]\s*([A-Za-z0-9]+)/);
        return m2 ? m2[1] : null;
    }

    function getRefundParamsFromEntry(entry) {
        const actionLink = entry.querySelector('a[href*="/v4/trade/refund/detail?"]');
        if (!actionLink) return null;
        const href = actionLink.getAttribute('href');
        const params = new URLSearchParams(href.split('?')[1]);
        const orderNo = params.get('orderNo');
        const itemId  = params.get('itemId');
        if (orderNo && itemId) return { orderNo, itemId };
        return null;
    }

    function getProductNameFromEntry(entry) {
        // 订单列表：多个 .goods-title a，取 title 或文本
        const titles = entry.querySelectorAll('.goods-title a');
        if (titles.length > 0) {
            return Array.from(titles)
                .map(a => (a.getAttribute('title') || a.textContent || '').trim())
                .filter(Boolean);
        }
        // 售后列表：.LXT2i
        const productDiv = entry.querySelector('div.LXT2i');
        if (productDiv) return [productDiv.textContent.trim()];
        return [];
    }

    function getProductNumFromEntry(entry) {
        // 从 .goods-info__unit（例如“1件”）里提取数字并求和
        const units = entry.querySelectorAll('.goods-info__unit');
        let sum = 0;
        units.forEach(u => {
            const m = (u.textContent || '').match(/(\d+)/);
            if (m) sum += parseInt(m[1], 10);
        });
        return sum;
    }

    /* ==================== 接口请求 ==================== */
    async function fetchOrderDetail(orderNo) {
        const url = `https://www.youzan.com/v4/trade/order/detail/fetch.json?orderNo=${encodeURIComponent(orderNo)}`;
        const res = await fetch(url, { credentials: 'include', headers: { 'Accept': 'application/json, text/plain, */*' } });
        if (!res.ok) throw new Error('订单详情请求失败: HTTP ' + res.status);
        const json = await res.json();
        if (json.code !== 0) throw new Error('订单详情返回错误: ' + json.msg);
        return json.data;
    }

    async function fetchRefundDetail(orderNo, itemId) {
        const url = `https://www.youzan.com/v4/trade/refund/detail/fetch.json?orderNo=${encodeURIComponent(orderNo)}&itemId=${encodeURIComponent(itemId)}`;
        const res = await fetch(url, { credentials: 'include', headers: { 'Accept': 'application/json, text/plain, */*' } });
        if (!res.ok) throw new Error('退款详情请求失败: HTTP ' + res.status);
        const json = await res.json();
        if (json.code !== 0) throw new Error('退款详情返回错误: ' + json.msg);
        return json.data;
    }

    async function fetchDeliveryList(orderNo) {
        const url = `https://www.youzan.com/v4/trade/order/detail/getDeliveryList.json?orderNo=${encodeURIComponent(orderNo)}`;
        const res = await fetch(url, { credentials: 'include', headers: { 'Accept': 'application/json, text/plain, */*' } });
        if (!res.ok) throw new Error('物流信息请求失败: HTTP ' + res.status);
        return res.json();
    }

    async function fetchUserInfo(orderNo, csrfToken) {
        const url = 'https://www.youzan.com/v4/trade/order/user/getBlurredInfo.json';
        const body = {
            orderNo: orderNo,
            csrf_token: csrfToken || '',
            searchKey: [
                { path: 'orderAddressInfo', key: 'userName' },
                { path: 'orderAddressInfo', key: 'tel' },
                { path: 'orderAddressInfo', key: 'addressDetail' },
                { path: 'mainOrderInfo',    key: 'selfFetchUserName' },
                { path: 'mainOrderInfo',    key: 'idCardName' },
                { path: 'mainOrderInfo',    key: 'idCardNo' }
            ]
        };
        const res = await fetch(url, {
            method: 'POST',
            credentials: 'include',
            headers: { 'Content-Type': 'application/json;charset=UTF-8', 'Accept': 'application/json, text/plain, */*' },
            body: JSON.stringify(body)
        });
        if (!res.ok) throw new Error('用户信息请求失败: HTTP ' + res.status);
        const json = await res.json();
        if (json.code !== 0) throw new Error('用户信息返回错误: ' + json.msg);
        return json.data;
    }

    /* ==================== 数据提取 ==================== */
    function extractOrderAddress(orderData) {
        const empty = { province: '', city: '', county: '' };
        if (!orderData) return empty;
        return {
            province: orderData.province || '',
            city: orderData.city || '',
            county: orderData.county || ''
        };
    }

    // 汇总所有发货单：运单号 / 商品 / 数量
    function extractDeliveryInfo(resp) {
        const result = {
            orderNo: '',
            expressList: [],
            productTitles: [],
            productNum: 0,
            itemIds: []
        };
        if (!resp || resp.code !== 0) return result;
        const list = resp.data;
        if (!Array.isArray(list) || list.length === 0) return result;

        for (const delivery of list) {
            if (delivery.orderNo && !result.orderNo) result.orderNo = delivery.orderNo;

            const exp = delivery.expressDetail;
            if (exp && exp.expressNo) {
                const name = exp.expressName ? exp.expressName + ' ' : '';
                result.expressList.push(name + exp.expressNo);
            }

            const items = delivery.deliveryItems || [];
            for (const it of items) {
                if (it.title) result.productTitles.push(it.title);
                result.productNum += (it.num || 0);
                const id = it.itemIdStr || (it.itemId != null ? String(it.itemId) : '');
                if (id) result.itemIds.push(id);
            }
        }
        return result;
    }

    function extractUserInfo(data) {
        const out = { userName: '', tel: '', addressDetail: '' };
        if (!data || !Array.isArray(data.searchResults)) return out;
        for (const item of data.searchResults) {
            if (!item) continue;
            if (item.key === 'userName') out.userName = item.value || '';
            else if (item.key === 'tel') out.tel = item.value || '';
            else if (item.key === 'addressDetail') out.addressDetail = item.value || '';
        }
        return out;
    }

    function extractReturnTracking(refundData) {
        if (!refundData) return [];
        const result = [];
        const conMessages = refundData.conMessage || [];
        for (const msg of conMessages) {
            if (msg && msg.operationType === 'RefundReturnGoods') {
                const detail = msg.messageDetail || {};
                if (detail.logisticsNo) result.push(String(detail.logisticsNo));
            }
        }
        if (result.length === 0 && refundData.refundLogistics && refundData.refundLogistics.logisticsNo) {
            result.push(String(refundData.refundLogistics.logisticsNo));
        }
        return result;
    }

    /* ==================== 地址组装（去重） ==================== */
    function buildFullAddress(province, city, county, addressDetail) {
        const p = String(province || '').trim();
        const c = String(city || '').trim();
        const d = String(county || '').trim();
        const detail = String(addressDetail || '').trim();
        if (!detail) return [p, c, d].filter(Boolean).join(' ');

        const detailHasProvince = p && detail.includes(p);
        const detailHasCity     = c && detail.includes(c);
        const detailHasCounty   = d && detail.includes(d);
        const prefixAllPresent = (!p || detailHasProvince)
                              && (!c || detailHasCity)
                              && (!d || detailHasCounty);
        if (prefixAllPresent) return detail;

        const prefixParts = [];
        if (p && !detailHasProvince) prefixParts.push(p);
        if (c && !detailHasCity)     prefixParts.push(c);
        if (d && !detailHasCounty)   prefixParts.push(d);
        return prefixParts.length ? prefixParts.join(' ') + ' ' + detail : detail;
    }

    /* ==================== 主流程 ==================== */
    async function buildCopyText(entry) {
        const orderNo = getOrderNoFromEntry(entry);
        if (!orderNo) throw new Error('未找到订单编号');

        // 订单列表页允许没有售后记录，此时 refundParams 为 null
        const refundParams = getRefundParamsFromEntry(entry);
        const csrfToken = await waitForCsrf();

        const tasks = [
            fetchOrderDetail(orderNo).catch(e => { console.warn('[订单详情]', e); return null; }),
            fetchDeliveryList(orderNo).catch(e => { console.warn('[物流信息]', e); return null; }),
            fetchUserInfo(orderNo, csrfToken).catch(e => { console.warn('[用户信息]', e); return null; }),
            refundParams
                ? fetchRefundDetail(refundParams.orderNo, refundParams.itemId).catch(e => { console.warn('[退款详情]', e); return null; })
                : Promise.resolve(null)
        ];
        const [orderData, deliveryResp, userData, refundData] = await Promise.all(tasks);

        const orderAddr = extractOrderAddress(orderData);
        const delivery  = extractDeliveryInfo(deliveryResp);
        const user      = extractUserInfo(userData);
        const returnNos = extractReturnTracking(refundData);

        const lines = [];

        // 订单编号
        lines.push(`订单编号：${delivery.orderNo || orderNo}`);

        // 运单号（可多个，用 / 分隔）
        if (delivery.expressList.length) {
            lines.push(`运单号：${delivery.expressList.join(' / ')}`);
        }

        // 商品名称（优先接口，回退 DOM）
        const productTitles = delivery.productTitles.length
            ? delivery.productTitles
            : getProductNameFromEntry(entry);
        if (productTitles.length) {
            lines.push(`商品名称：${productTitles.join(' / ')}`);
        }

        // 商品数量（优先接口求和，回退 DOM 求和）
        const productNum = delivery.productNum || getProductNumFromEntry(entry);
        if (productNum) {
            lines.push(`商品数量：${productNum}件`);
        }

        // 收货人信息
        const detailAddr = user.addressDetail || '';
        const fullAddress = buildFullAddress(orderAddr.province, orderAddr.city, orderAddr.county, detailAddr);
        const finalName = user.userName || '';
        const finalPhone = user.tel || '';
        if (fullAddress || finalName || finalPhone) {
            lines.push(`收货人信息：${fullAddress}, ${finalName}, ${finalPhone}`);
        }

        // 退货单号（可能没有）
        if (returnNos.length) {
            lines.push(`退货单号：${returnNos.join(' / ')}`);
        }

        return lines.join('\n');
    }

    /* ==================== 按钮创建 ==================== */
    function createCopyButton(entry) {
        let header;
        if (isOrderListPage()) {
            // 订单列表：追加到右上角操作按钮组
            header = entry.querySelector('.list-item-header-row .operation-btn')
                  || entry.querySelector('.operation-btn')
                  || entry.querySelector('.list-item-header-row');
        } else {
            // 售后列表：追加到条目头部
            header = entry.querySelector('div.fJ7gc');
        }
        if (!header) return false;
        if (header.querySelector('.custom-copy-all-btn')) return true;

        const btn = document.createElement('button');
        btn.className = 'fake-zent-btn-text fake-zent-btn custom-copy-all-btn';
        btn.type = 'button';
        btn.style.cssText = `
            margin-left: 8px;
            background: transparent;
            border: none;
            padding: 0;
            font-size: inherit;
            line-height: inherit;
            color: inherit;
            cursor: pointer;
        `;
        btn.innerHTML = '<span>复制全部</span>';

        btn.addEventListener('click', async function (e) {
            e.stopPropagation();
            const originalText = btn.innerHTML;
            btn.innerHTML = '<span>⏳ 获取中...</span>';
            btn.disabled = true;

            try {
                const finalText = await buildCopyText(entry);
                console.log('[复制] 生成内容：\n' + finalText);

                if (typeof GM_setClipboard !== 'undefined') {
                    GM_setClipboard(finalText, 'text');
                } else {
                    await navigator.clipboard.writeText(finalText);
                }

                btn.innerHTML = '<span style="color:green;">✅ 已复制</span>';
                setTimeout(() => {
                    btn.innerHTML = originalText;
                    btn.disabled = false;
                }, 1500);
            } catch (error) {
                console.error('[复制] 失败：', error);
                alert('复制失败：' + error.message);
                btn.innerHTML = originalText;
                btn.disabled = false;
            }
        });

        header.appendChild(btn);
        return true;
    }

    /* ==================== 页面处理 ==================== */
    function processEntries() {
        const entries = document.querySelectorAll(ENTRY_SELECTOR);
        entries.forEach(entry => createCopyButton(entry));
    }

    /* ==================== 监听与兜底 ==================== */
    // 订单列表使用 hash 路由，需要额外监听 hashchange
    window.addEventListener('popstate',   () => setTimeout(processEntries, 500));
    window.addEventListener('hashchange', () => setTimeout(processEntries, 500));

    const observer = new MutationObserver((mutations) => {
        for (let mutation of mutations) {
            if (mutation.type === 'childList' && mutation.addedNodes.length) {
                for (let node of mutation.addedNodes) {
                    if (node.nodeType === 1) {
                        if ((node.matches && node.matches(ENTRY_SELECTOR)) ||
                            (node.querySelector && node.querySelector(ENTRY_SELECTOR))) {
                            setTimeout(processEntries, 100);
                            return;
                        }
                    }
                }
            }
        }
    });
    observer.observe(document.body, { childList: true, subtree: true });

    setInterval(() => {
        const entries = document.querySelectorAll(ENTRY_SELECTOR);
        for (let entry of entries) {
            const header = isOrderListPage()
                ? (entry.querySelector('.operation-btn') || entry.querySelector('.list-item-header-row'))
                : entry.querySelector('div.fJ7gc');
            if (header && !header.querySelector('.custom-copy-all-btn')) {
                processEntries();
                break;
            }
        }
    }, 2000);

    function init() {
        processEntries();
        // 兜底延迟再扫几次，覆盖初始渲染
        setTimeout(processEntries, 500);
        setTimeout(processEntries, 1500);
        console.log('[复制助手] 页面：' + (isOrderListPage() ? '订单列表' : '售后列表') +
            ' | csrf_token：' + (getCsrfToken() ? '已捕获' : '等待中…'));
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();