// ==UserScript==
// @name         金橙 - 物流识别与拆单模板生成
// @namespace    http://tampermonkey.net/
// @version      2.4
// @description  上传订单文件，调用有赞物流识别接口，生成 BIFF8 .xls 拆单发货模板（悬浮图标 / 可折叠 / 可拖动）
// @author       -
// @match        https://www.youzan.com/v4/trade/delivery/batch*
// @require      https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js
// @grant        none
// ==/UserScript==

(function () {
    'use strict';

    const API_URL = 'https://www.youzan.com/v4/trade/delivery/queryAutoExpressCompany.json';
    const CONCURRENCY = 5;
    const FAIL_TEXT = '识别失败';
    const SHEET_NAME = '拆单发货模版3';

    // ============================================================
    // csrf_token 获取（页面真实 window + 轮询等待）
    // ============================================================
    const pageWindow = (typeof unsafeWindow !== 'undefined') ? unsafeWindow : window;

    function getCsrfToken() {
        try {
            if (pageWindow && pageWindow._global && pageWindow._global.csrf_token) return pageWindow._global.csrf_token;
        } catch (e) {}
        try {
            if (window._global && window._global.csrf_token) return window._global.csrf_token;
        } catch (e) {}
        return null;
    }

    function sleep(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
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

    // ============================================================
    // UI 注入：悬浮图标 + 可折叠可拖动面板
    // ============================================================
    function injectUI() {
        const container = document.createElement('div');
        container.id = 'yzy-batch-helper';
        container.style.cssText = 'position: fixed; z-index: 999999;';
        container.style.left = (window.innerWidth - 68) + 'px';
        container.style.top = '100px';

        // ---------- 悬浮小图标 ----------
        const fab = document.createElement('div');
        fab.id = 'yzy-fab';
        fab.title = '点击展开 / 拖动移动';
        fab.style.cssText = `
            width: 48px;
            height: 48px;
            border-radius: 50%;
            background: linear-gradient(135deg, #2b7de9, #1a5cbf);
            color: #fff;
            font-size: 22px;
            display: flex;
            align-items: center;
            justify-content: center;
            cursor: pointer;
            box-shadow: 0 4px 12px rgba(43,125,233,0.4);
            user-select: none;
            transition: transform 0.15s, box-shadow 0.15s;
        `;
        fab.textContent = '📦';
        fab.addEventListener('mouseenter', () => {
            fab.style.transform = 'scale(1.08)';
            fab.style.boxShadow = '0 6px 16px rgba(43,125,233,0.5)';
        });
        fab.addEventListener('mouseleave', () => {
            fab.style.transform = 'scale(1)';
            fab.style.boxShadow = '0 4px 12px rgba(43,125,233,0.4)';
        });

        // ---------- 完整面板 ----------
        const panel = document.createElement('div');
        panel.id = 'yzy-panel';
        panel.style.cssText = `
            display: none;
            width: 340px;
            background: #fff;
            border: 1px solid #ddd;
            border-radius: 8px;
            box-shadow: 0 4px 12px rgba(0,0,0,0.15);
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
            font-size: 13px;
            overflow: hidden;
        `;

        // 标题栏（拖动把手）
        const header = document.createElement('div');
        header.id = 'yzy-panel-header';
        header.style.cssText = `
            padding: 10px 14px;
            background: linear-gradient(135deg, #2b7de9, #1a5cbf);
            color: #fff;
            cursor: move;
            display: flex;
            justify-content: space-between;
            align-items: center;
            user-select: none;
            font-weight: 500;
        `;
        header.innerHTML = `
            <span style="display:flex; align-items:center; gap:6px;">📦 批量发货助手</span>
            <span id="yzy-collapse-btn" title="折叠" style="
                cursor: pointer;
                font-size: 20px;
                line-height: 1;
                padding: 2px 8px;
                border-radius: 4px;
                transition: background 0.15s;
            ">−</span>
        `;

        const collapseBtn = header.querySelector('#yzy-collapse-btn');
        collapseBtn.addEventListener('mouseenter', () => {
            collapseBtn.style.background = 'rgba(255,255,255,0.2)';
        });
        collapseBtn.addEventListener('mouseleave', () => {
            collapseBtn.style.background = 'transparent';
        });
        collapseBtn.addEventListener('mousedown', (e) => e.stopPropagation());
        collapseBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            togglePanel(false);
        });

        // 面板内容
        const body = document.createElement('div');
        body.id = 'yzy-panel-body';
        body.style.cssText = 'padding: 14px;';
        body.innerHTML = `
            <div style="margin-bottom:10px;">
                <label style="display:block; margin-bottom:4px; color:#666;">上传订单文件 (.xlsx/.xls/.csv)</label>
                <input type="file" id="yzy-file-input" accept=".xlsx,.xls,.csv" style="width:100%;">
                <div style="font-size:11px; color:#999; margin-top:2px;">
                    必需列：订单号、商品规格ID、快递单号（列名含“单号”即可）<br>
                    输出：BIFF8 .xls / 单工作表「${SHEET_NAME}」
                </div>
            </div>
            <button id="yzy-process-btn" style="width:100%; padding:8px; background:#2b7de9; color:#fff; border:none; border-radius:4px; cursor:pointer; font-size:14px;">
                解析并生成模板
            </button>
            <div id="yzy-progress" style="margin-top:8px; font-size:12px; color:#2b7de9; display:none;"></div>
            <div id="yzy-log" style="margin-top:8px; max-height:140px; overflow-y:auto; font-size:12px; color:#555; background:#f9f9f9; padding:6px; border-radius:4px; border:1px solid #eee;"></div>
        `;

        panel.appendChild(header);
        panel.appendChild(body);
        container.appendChild(fab);
        container.appendChild(panel);
        document.body.appendChild(container);

        makeDraggable(container, fab, {
            onClick: () => togglePanel(true),
        });
        makeDraggable(container, header, {});

        document.getElementById('yzy-process-btn').addEventListener('click', handleProcess);
    }

    // ============================================================
    // 展开 / 折叠
    // ============================================================
    function togglePanel(show) {
        const fab = document.getElementById('yzy-fab');
        const panel = document.getElementById('yzy-panel');
        const container = document.getElementById('yzy-batch-helper');
        if (!fab || !panel) return;

        if (show) {
            fab.style.display = 'none';
            panel.style.display = 'block';
            requestAnimationFrame(() => clampIntoViewport(container));
        } else {
            fab.style.display = 'flex';
            panel.style.display = 'none';
        }
    }

    function clampIntoViewport(container) {
        if (!container) return;
        const rect = container.getBoundingClientRect();
        let newLeft = rect.left;
        let newTop = rect.top;
        if (rect.right > window.innerWidth) newLeft = window.innerWidth - rect.width;
        if (rect.bottom > window.innerHeight) newTop = window.innerHeight - rect.height;
        if (newLeft < 0) newLeft = 0;
        if (newTop < 0) newTop = 0;
        if (newLeft !== rect.left || newTop !== rect.top) {
            container.style.right = 'auto';
            container.style.bottom = 'auto';
            container.style.left = newLeft + 'px';
            container.style.top = newTop + 'px';
        }
    }

    // ============================================================
    // 拖动逻辑
    // ============================================================
    function makeDraggable(el, handle, options = {}) {
        const onClick = options.onClick;
        let isDown = false;
        let isDrag = false;
        let startX = 0, startY = 0;
        let startLeft = 0, startTop = 0;

        handle.addEventListener('mousedown', (e) => {
            if (e.button !== 0) return;
            isDown = true;
            isDrag = false;
            startX = e.clientX;
            startY = e.clientY;
            const rect = el.getBoundingClientRect();
            startLeft = rect.left;
            startTop = rect.top;
            e.preventDefault();
        });

        document.addEventListener('mousemove', (e) => {
            if (!isDown) return;
            const dx = e.clientX - startX;
            const dy = e.clientY - startY;
            if (!isDrag && (Math.abs(dx) > 3 || Math.abs(dy) > 3)) {
                isDrag = true;
                el.style.right = 'auto';
                el.style.bottom = 'auto';
                el.style.left = startLeft + 'px';
                el.style.top = startTop + 'px';
                document.body.style.userSelect = 'none';
                document.body.style.cursor = 'grabbing';
            }
            if (isDrag) {
                el.style.left = (startLeft + dx) + 'px';
                el.style.top = (startTop + dy) + 'px';
            }
        });

        document.addEventListener('mouseup', () => {
            if (!isDown) return;
            const wasDrag = isDrag;
            isDown = false;
            isDrag = false;
            document.body.style.userSelect = '';
            document.body.style.cursor = '';
            if (!wasDrag && onClick) onClick();
        });
    }

    // ============================================================
    // 日志 / 工具
    // ============================================================
    function log(msg, isError = false) {
        const el = document.getElementById('yzy-log');
        if (!el) return;
        const div = document.createElement('div');
        div.style.color = isError ? '#d9534f' : '#555';
        div.textContent = `[${new Date().toLocaleTimeString()}] ${msg}`;
        el.appendChild(div);
        el.scrollTop = el.scrollHeight;
    }

    function setProgress(text) {
        const el = document.getElementById('yzy-progress');
        if (!el) return;
        el.style.display = 'block';
        el.textContent = text;
    }

    function findColumn(header, patterns, excludePatterns = []) {
        for (let i = 0; i < header.length; i++) {
            const h = String(header[i] || '').trim();
            if (!h) continue;
            if (excludePatterns.some(p => h.includes(p))) continue;
            if (patterns.some(p => h.includes(p))) return i;
        }
        return -1;
    }

    // ============================================================
    // 主处理流程
    // ============================================================
    async function handleProcess() {
        const fileInput = document.getElementById('yzy-file-input');
        const file = fileInput.files[0];
        if (!file) { log('请先选择文件', true); return; }

        // 用轮询等待 csrf_token（页面加载完成后可能稍晚才挂到 _global）
        log('正在获取 csrf_token ...');
        const csrfToken = await waitForCsrf(5000);
        if (!csrfToken) {
            log('未找到 csrf_token，请确认已登录有赞后台并刷新页面后重试', true);
            return;
        }
        log('csrf_token 获取成功');

        let workbook;
        try {
            const data = await file.arrayBuffer();
            workbook = XLSX.read(data, { type: 'array' });
        } catch (e) {
            log('文件读取失败: ' + e.message, true);
            return;
        }

        const sheet = workbook.Sheets[workbook.SheetNames[0]];
        const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' });
        if (rows.length < 2) { log('文件内容为空或少于2行', true); return; }

        const header = rows[0].map(h => String(h).trim());

        const orderIdx   = findColumn(header, ['订单号', '订单编号'], ['商品', '售后']);
        const barcodeIdx = findColumn(header, ['商品规格ID', '规格ID', '规格id', '商品编号', '条码']);
        const expressIdx = findColumn(header, ['单号'], ['订单']);

        const missing = [];
        if (orderIdx === -1)   missing.push('订单号');
        if (barcodeIdx === -1) missing.push('商品规格ID');
        if (expressIdx === -1) missing.push('快递单号（列名含“单号”）');
        if (missing.length > 0) {
            log(`缺少必需列: ${missing.join('、')}`, true);
            log(`当前表头: ${header.join(' | ')}`, true);
            return;
        }
        log(`列定位成功 → 订单号[${header[orderIdx]}] 商品规格ID[${header[barcodeIdx]}] 快递单号[${header[expressIdx]}]`);

        const dataRows = rows.slice(1).filter(r => String(r[orderIdx] || '').trim());
        if (dataRows.length === 0) { log('没有有效数据行', true); return; }
        log(`共 ${dataRows.length} 条记录`);

        const expressNos = dataRows.map(r => String(r[expressIdx] || '').trim());
        const uniqueExpressNos = [...new Set(expressNos.filter(n => n))];
        log(`去重后待识别快递单号 ${uniqueExpressNos.length} 个`);

        const companyMap = {};
        let done = 0;
        const total = uniqueExpressNos.length;
        setProgress(`识别进度: 0/${total}`);

        await concurrentPool(uniqueExpressNos, CONCURRENCY, async (expressNo) => {
            try {
                const company = await queryExpressCompany(expressNo, csrfToken);
                companyMap[expressNo] = company || FAIL_TEXT;
            } catch (e) {
                companyMap[expressNo] = FAIL_TEXT;
            }
            done++;
            if (done % 5 === 0 || done === total) {
                setProgress(`识别进度: ${done}/${total}`);
            }
        });

        log('物流识别完成，开始生成 BIFF8 .xls 模板...');

        const aoa = [['订单号', '商品规格ID', '商品数量', '物流公司', '物流单号']];
        dataRows.forEach(r => {
            const expressNo = String(r[expressIdx] || '').trim();
            const company = expressNo ? (companyMap[expressNo] || FAIL_TEXT) : FAIL_TEXT;
            aoa.push([
                String(r[orderIdx]   || '').trim(),
                String(r[barcodeIdx] || '').trim(),
                1,
                company,
                expressNo,
            ]);
        });

        const ws = XLSX.utils.aoa_to_sheet(aoa, { raw: true });

        const range = XLSX.utils.decode_range(ws['!ref']);
        const TEXT_COLS = [0, 1, 3, 4];
        for (let R = 1; R <= range.e.r; R++) {
            for (const C of TEXT_COLS) {
                const addr = XLSX.utils.encode_cell({ r: R, c: C });
                if (!ws[addr]) continue;
                ws[addr].t = 's';
                ws[addr].v = String(ws[addr].v ?? '');
                ws[addr].z = '@';
            }
            const qtyAddr = XLSX.utils.encode_cell({ r: R, c: 2 });
            if (ws[qtyAddr]) {
                ws[qtyAddr].t = 'n';
                ws[qtyAddr].v = 1;
                ws[qtyAddr].z = '0';
            }
        }

        ws['!cols'] = [
            { wch: 30 },
            { wch: 18 },
            { wch: 10 },
            { wch: 16 },
            { wch: 22 },
        ];

        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, SHEET_NAME);

        const wbout = XLSX.write(wb, { bookType: 'biff8', type: 'array' });
        const blob = new Blob([wbout], { type: 'application/vnd.ms-excel' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        const baseName = file.name.replace(/\.[^.]+$/, '');
        a.download = `${baseName}_${SHEET_NAME}.xls`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);

        const failCount = Object.values(companyMap).filter(v => v === FAIL_TEXT).length;
        log(`✅ 已生成 BIFF8 .xls | 工作表「${SHEET_NAME}」| ${aoa.length - 1} 行 | 失败 ${failCount} 个单号`, failCount > 0);
        setProgress(`完成! 共 ${aoa.length - 1} 行`);
    }

    // ============================================================
    // 调用物流识别接口
    // ============================================================
    async function queryExpressCompany(expressNo, csrfToken) {
        const url = `${API_URL}?expressNo=${encodeURIComponent(expressNo)}&csrf_token=${encodeURIComponent(csrfToken)}`;
        const resp = await fetch(url, {
            method: 'GET',
            credentials: 'include',
            headers: { 'Accept': 'application/json' },
        });
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const json = await resp.json();
        if (json && json.code === 0 && Array.isArray(json.data) && json.data.length > 0) {
            return json.data[0].expressName || '';
        }
        return '';
    }

    // ============================================================
    // 并发池
    // ============================================================
    async function concurrentPool(items, limit, worker) {
        let i = 0;
        const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
            while (i < items.length) {
                const idx = i++;
                await worker(items[idx], idx);
            }
        });
        await Promise.all(runners);
    }

    // ============================================================
    // 启动
    // ============================================================
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', injectUI);
    } else {
        injectUI();
    }
})();