// ==UserScript==
// @name         金橙-有赞订单批量修改备注（CSV上传）
// @namespace    http://tampermonkey.net/
// @version      1.2
// @description  上传CSV，逐行修改订单备注（x-www-form-urlencoded），支持GBK/UTF-8，科学计数法警告
// @match        https://www.youzan.com/v4/trade/order/index*
// @grant        unsafeWindow
// @run-at       document-idle
// ==/UserScript==

(function () {
    'use strict';

    const pageWin = (typeof unsafeWindow !== 'undefined') ? unsafeWindow : window;
    const API_URL = 'https://www.youzan.com/v4/trade/order/remark.json';
    const DELAY_MS = 250;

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

    const sleep = ms => new Promise(r => setTimeout(r, ms));

    /* ==================== 智能读取 CSV 文件 ==================== */
    async function readFileSmartly(file) {
        const buf = await file.arrayBuffer();
        const bytes = new Uint8Array(buf);

        if (bytes.length >= 3 && bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF) {
            return new TextDecoder('utf-8').decode(bytes.subarray(3));
        }
        if (bytes.length >= 2 && bytes[0] === 0xFF && bytes[1] === 0xFE) {
            return new TextDecoder('utf-16le').decode(bytes.subarray(2));
        }
        if (bytes.length >= 2 && bytes[0] === 0xFE && bytes[1] === 0xFF) {
            return new TextDecoder('utf-16be').decode(bytes.subarray(2));
        }

        try {
            return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        } catch (e) {}

        const gbkNames = ['gb18030', 'gbk', 'gb2312'];
        for (const name of gbkNames) {
            try {
                const decoded = new TextDecoder(name, { fatal: false }).decode(bytes);
                const badCount = (decoded.match(/\uFFFD/g) || []).length;
                if (badCount / Math.max(decoded.length, 1) < 0.01) return decoded;
            } catch (e) {}
        }

        return new TextDecoder('utf-8').decode(bytes);
    }

    /* ==================== CSV 解析 ==================== */
    function parseCSV(text) {
        if (!text) return [];
        if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
        const rows = [];
        let row = [];
        let field = '';
        let inQuotes = false;
        for (let i = 0; i < text.length; i++) {
            const ch = text[i];
            if (inQuotes) {
                if (ch === '"') {
                    if (text[i + 1] === '"') { field += '"'; i++; }
                    else inQuotes = false;
                } else field += ch;
            } else {
                if (ch === '"') inQuotes = true;
                else if (ch === ',') { row.push(field); field = ''; }
                else if (ch === '\r') { /* skip */ }
                else if (ch === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
                else field += ch;
            }
        }
        if (field !== '' || row.length) { row.push(field); rows.push(row); }
        return rows.filter(r => r.some(c => String(c).trim() !== ''));
    }

    /* ==================== 科学计数法检测 ==================== */
    // 只匹配纯数字形式的科学计数法，如 7.91585E+13 / 9.3063e+12 / 1.23E-5
    // 订单号以字母 E 开头（如 E2026...）不会被误判
    function isScientificNotation(v) {
        return /^-?\d+(?:\.\d+)?[eE][+-]?\d+$/.test(String(v).trim());
    }

    /* ==================== 修改备注 API（x-www-form-urlencoded） ==================== */
    async function updateRemark(orderNo, remark) {
        const csrf = getCsrfToken();
        if (!csrf) throw new Error('未获取到 csrf_token');

        const body = new URLSearchParams();
        body.append('remark', remark);
        body.append('orderNo', orderNo);
        body.append('csrf_token', csrf);

        const res = await fetch(API_URL, {
            method: 'PUT',
            credentials: 'include',
            headers: {
                'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
                'Accept': 'application/json, text/plain, */*'
            },
            body: body.toString()
        });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
    }

    /* ==================== State ==================== */
    let csvRows = [];
    let orderColIndex = -1;
    let remarkColIndexes = [];
    let colLabels = {};
    let submitting = false;
    let aborted = false;
    let panel = null;
    let expanded = false;

    /* ==================== 样式 ==================== */
    function injectStyle() {
        const style = document.createElement('style');
        style.textContent = `
            #yz-remark-fab {
                position: fixed; right: 20px; bottom: 100px; z-index: 2147483646;
                width: 56px; height: 56px; border-radius: 50%;
                background: linear-gradient(135deg, #155bd4, #2f6bff);
                color: #fff; font-size: 12px; font-weight: 600;
                display: flex; align-items: center; justify-content: center;
                cursor: pointer; box-shadow: 0 6px 20px rgba(21,91,212,.4);
                user-select: none; transition: transform .2s;
            }
            #yz-remark-fab:hover { transform: scale(1.08); }

            #yz-remark-panel {
                position: fixed; right: 20px; bottom: 170px; z-index: 2147483647;
                width: 820px; max-width: calc(100vw - 40px);
                max-height: 80vh;
                background: #fff; border-radius: 10px;
                box-shadow: 0 12px 40px rgba(0,0,0,.2);
                font-family: -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;
                font-size: 13px; color: #333;
                display: none; flex-direction: column;
            }
            #yz-remark-panel.open { display: flex; }

            .yz-header {
                padding: 12px 16px; border-bottom: 1px solid #eef0f4;
                display: flex; align-items: center; justify-content: space-between;
                font-weight: 600; font-size: 14px;
            }
            .yz-header .yz-close {
                cursor: pointer; color: #8a94a6; font-size: 20px; padding: 0 6px;
                line-height: 1; user-select: none;
            }
            .yz-header .yz-close:hover { color: #333; }

            .yz-body { padding: 12px 16px; overflow: auto; flex: 1; }

            .yz-toolbar { display: flex; align-items: center; gap: 10px; margin-bottom: 10px; }
            .yz-toolbar label.btn {
                display: inline-block; padding: 6px 14px; background: #155bd4; color: #fff;
                border-radius: 6px; cursor: pointer; font-weight: 500;
            }
            .yz-toolbar label.btn:hover { background: #0f47ad; }
            .yz-toolbar input[type=file] { display: none; }
            .yz-toolbar .file-info { color: #8a94a6; }

            .yz-warn-banner {
                display: none;
                margin-bottom: 10px;
                padding: 8px 12px;
                background: #fff8e6;
                border: 1px solid #ffe0a3;
                color: #a06b00;
                border-radius: 6px;
                font-size: 12px;
                line-height: 1.6;
            }
            .yz-warn-banner.show { display: block; }

            .yz-table-wrap {
                max-height: 340px; overflow: auto; border: 1px solid #eef0f4;
                border-radius: 6px; margin-bottom: 10px;
            }
            .yz-table { width: 100%; border-collapse: collapse; font-size: 12px; }
            .yz-table th, .yz-table td {
                border-bottom: 1px solid #eef0f4; padding: 6px 8px;
                text-align: left; white-space: nowrap; vertical-align: top;
            }
            .yz-table thead th {
                position: sticky; top: 0; background: #f7f9fc; z-index: 2;
            }
            .yz-table thead th .col-name { font-weight: 600; margin-bottom: 4px; }
            .yz-table thead th .col-ctl {
                display: flex; align-items: center; gap: 6px; font-weight: normal;
                color: #666; margin-bottom: 4px;
            }
            .yz-table thead th .col-ctl label {
                display: inline-flex; align-items: center; gap: 2px;
                cursor: pointer; font-size: 11px;
            }
            .yz-table thead th .label-input {
                width: 100%; box-sizing: border-box;
                padding: 2px 4px; border: 1px solid #dfe3ea; border-radius: 3px;
                font-size: 11px; outline: none;
            }
            .yz-table tbody td.status { font-size: 11px; color: #8a94a6; }
            .yz-table tbody td.status.ok { color: #22a06b; }
            .yz-table tbody td.status.fail { color: #c0392b; }

            /* 科学计数法警告样式 */
            .yz-table td.sn-warn {
                background: #fff3f3;
                color: #c0392b;
                font-weight: 600;
                position: relative;
            }
            .yz-table td.sn-warn::after {
                content: '⚠';
                margin-left: 4px;
                color: #c0392b;
                cursor: help;
            }

            .yz-footer {
                padding: 10px 16px; border-top: 1px solid #eef0f4;
                display: flex; align-items: center; gap: 10px;
            }
            .yz-footer .progress { flex: 1; color: #666; font-size: 12px; }
            .yz-footer button {
                padding: 6px 16px; border: none; border-radius: 6px;
                font-size: 13px; font-weight: 500; cursor: pointer;
            }
            .yz-footer button.primary { background: #155bd4; color: #fff; }
            .yz-footer button.primary:hover:not(:disabled) { background: #0f47ad; }
            .yz-footer button.primary:disabled { background: #a9c1ff; cursor: not-allowed; }
            .yz-footer button.danger { background: #c0392b; color: #fff; }
            .yz-footer button.danger:disabled { background: #e5a9a3; cursor: not-allowed; }

            .yz-empty { padding: 20px; text-align: center; color: #8a94a6; }
        `;
        document.head.appendChild(style);
    }

    /* ==================== 创建 UI ==================== */
    function createFab() {
        const fab = document.createElement('div');
        fab.id = 'yz-remark-fab';
        fab.textContent = '批量备注';
        fab.title = '点击展开批量修改备注';
        fab.addEventListener('click', () => {
            expanded = !expanded;
            panel.classList.toggle('open', expanded);
        });
        document.body.appendChild(fab);
    }

    function createPanel() {
        const div = document.createElement('div');
        div.id = 'yz-remark-panel';
        div.innerHTML = `
            <div class="yz-header">
                <span>订单批量修改备注</span>
                <span class="yz-close" title="收起">×</span>
            </div>
            <div class="yz-body">
                <div class="yz-toolbar">
                    <label class="btn" for="yz-file-input">选择 CSV 文件</label>
                    <input type="file" id="yz-file-input" accept=".csv,text/csv">
                    <span class="file-info" id="yz-file-info">未选择文件</span>
                </div>
                <div class="yz-warn-banner" id="yz-warn-banner"></div>
                <div class="yz-table-wrap" id="yz-table-wrap" style="display:none;">
                    <table class="yz-table" id="yz-table"></table>
                </div>
                <div class="yz-empty" id="yz-empty">请先上传 CSV 文件</div>
            </div>
            <div class="yz-footer">
                <div class="progress" id="yz-progress">等待开始</div>
                <button class="primary" id="yz-start" disabled>开始提交</button>
                <button class="danger" id="yz-stop" disabled>停止</button>
            </div>
        `;
        document.body.appendChild(div);
        return div;
    }

    function escapeHTML(str) {
        return String(str).replace(/[&<>"']/g, m => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
        }[m]));
    }

    /* ==================== 渲染表格 ==================== */
    function renderTable() {
        const tableWrap = panel.querySelector('#yz-table-wrap');
        const empty = panel.querySelector('#yz-empty');
        const warnBanner = panel.querySelector('#yz-warn-banner');
        const table = panel.querySelector('#yz-table');

        if (!csvRows.length) {
            tableWrap.style.display = 'none';
            empty.style.display = 'block';
            warnBanner.classList.remove('show');
            return;
        }
        tableWrap.style.display = 'block';
        empty.style.display = 'none';

        orderColIndex = -1;
        remarkColIndexes = [];
        colLabels = {};

        const headers = csvRows[0];
        const dataRows = csvRows.slice(1);

        // 检测科学计数法
        let snCount = 0;
        const snCols = new Set();
        dataRows.forEach(row => {
            row.forEach((v, cIdx) => {
                if (isScientificNotation(v)) {
                    snCount++;
                    snCols.add(cIdx);
                }
            });
        });

        if (snCount > 0) {
            const colNames = Array.from(snCols).map(i => headers[i] || `列${i+1}`).join('、');
            warnBanner.innerHTML = `⚠️ 检测到 <b>${snCount}</b> 个科学计数法数值（位于列：<b>${escapeHTML(colNames)}</b>），
                Excel 已丢失精度，提交后数据可能错误。
                <br>解决办法：在 Excel 中把该列设为「文本」格式，或用文本编辑器（Notepad++ / VSCode）直接编辑 CSV，保存后重新上传。`;
            warnBanner.classList.add('show');
        } else {
            warnBanner.classList.remove('show');
        }

        let html = '<thead><tr>';
        html += '<th style="width:40px;">#</th>';
        headers.forEach((h, idx) => {
            const colName = String(h || `列${idx + 1}`);
            colLabels[idx] = colName;
            html += `<th>
                <div class="col-name">${escapeHTML(colName)}</div>
                <div class="col-ctl">
                    <label><input type="radio" name="yz-order-col" value="${idx}"> 订单号</label>
                    <label><input type="checkbox" class="yz-remark-col" value="${idx}"> 备注</label>
                </div>
                <input type="text" class="label-input" data-col="${idx}" value="${escapeHTML(colName)}" placeholder="备注标签" style="display:none;">
            </th>`;
        });
        html += '<th style="width:90px;">状态</th>';
        html += '</tr></thead><tbody>';

        dataRows.forEach((row, rIdx) => {
            html += '<tr data-row="' + rIdx + '">';
            html += `<td>${rIdx + 1}</td>`;
            headers.forEach((_, cIdx) => {
                const raw = row[cIdx] != null ? String(row[cIdx]) : '';
                const isSN = isScientificNotation(raw);
                const cls = isSN ? ' class="sn-warn"' : '';
                const title = isSN
                    ? ` title="⚠ 科学计数法（精度已丢失），原始值可能为更大的数字"`
                    : ` title="${escapeHTML(raw)}"`;
                html += `<td${cls}${title}>${escapeHTML(raw)}</td>`;
            });
            html += `<td class="status" data-status="${rIdx}"></td>`;
            html += '</tr>';
        });
        html += '</tbody>';

        table.innerHTML = html;

        table.querySelectorAll('input[name="yz-order-col"]').forEach(radio => {
            radio.addEventListener('change', () => {
                orderColIndex = parseInt(radio.value, 10);
                updateStartButton();
            });
        });

        table.querySelectorAll('.yz-remark-col').forEach(cb => {
            cb.addEventListener('change', () => {
                const idx = parseInt(cb.value, 10);
                const labelInput = table.querySelector(`.label-input[data-col="${idx}"]`);
                if (cb.checked) {
                    if (!remarkColIndexes.includes(idx)) remarkColIndexes.push(idx);
                    remarkColIndexes.sort((a, b) => a - b);
                    labelInput.style.display = 'block';
                } else {
                    remarkColIndexes = remarkColIndexes.filter(i => i !== idx);
                    labelInput.style.display = 'none';
                }
                updateStartButton();
            });
        });

        table.querySelectorAll('.label-input').forEach(inp => {
            inp.addEventListener('input', () => {
                const idx = parseInt(inp.dataset.col, 10);
                colLabels[idx] = inp.value;
            });
        });

        updateStartButton();
    }

    function updateStartButton() {
        const btn = panel.querySelector('#yz-start');
        btn.disabled = !(csvRows.length > 1 && orderColIndex >= 0 && remarkColIndexes.length > 0 && !submitting);
    }

    function updateProgress(text) {
        panel.querySelector('#yz-progress').textContent = text;
    }

    function setRowStatus(rowIdx, status, text) {
        const td = panel.querySelector(`td.status[data-status="${rowIdx}"]`);
        if (!td) return;
        td.className = 'status ' + status;
        td.textContent = text;
    }

    /* ==================== 提交 ==================== */
    async function startSubmit() {
        if (submitting) return;
        if (orderColIndex < 0) { alert('请先选择"订单号"列'); return; }
        if (!remarkColIndexes.length) { alert('请选择至少一个"备注"列'); return; }

        const dataRows = csvRows.slice(1);
        if (!dataRows.length) { alert('CSV 中没有数据行'); return; }

        // 提交前检查科学计数法
        let snRows = 0;
        dataRows.forEach(row => {
            const orderNo = String(row[orderColIndex] || '').trim();
            if (isScientificNotation(orderNo)) { snRows++; return; }
            for (const idx of remarkColIndexes) {
                if (isScientificNotation(row[idx])) { snRows++; return; }
            }
        });
        if (snRows > 0) {
            const go = confirm(
                `⚠ 警告：有 ${snRows} 行数据包含科学计数法数值（精度已丢失）。\n\n` +
                `例如 7.91585E+13 无法还原为完整的 79158531948756，提交上去将是错误数据。\n\n` +
                `建议先在 Excel 中把数字列设为文本格式，或用文本编辑器直接编辑 CSV。\n\n` +
                `确定要强行提交吗？（不推荐）`
            );
            if (!go) return;
        }

        submitting = true;
        aborted = false;
        const startBtn = panel.querySelector('#yz-start');
        const stopBtn = panel.querySelector('#yz-stop');
        startBtn.disabled = true;
        stopBtn.disabled = false;

        let ok = 0, fail = 0;
        for (let i = 0; i < dataRows.length; i++) {
            if (aborted) break;
            const row = dataRows[i];
            const orderNo = String(row[orderColIndex] || '').trim();
            if (!orderNo) {
                setRowStatus(i, 'fail', '✗ 订单号为空');
                fail++;
                continue;
            }

            const parts = [];
            for (const idx of remarkColIndexes) {
                const v = String(row[idx] || '').trim();
                if (!v) continue;
                const label = (colLabels[idx] || `列${idx + 1}`).trim();
                parts.push(`${label}${v}`);
            }
            const remark = parts.join('###');

            setRowStatus(i, '', '⏳ 提交中…');
            updateProgress(`提交中 ${i + 1}/${dataRows.length} | 成功 ${ok}，失败 ${fail}`);

            try {
                const resp = await updateRemark(orderNo, remark);
                if (resp && resp.code === 0) {
                    setRowStatus(i, 'ok', '✓ 成功');
                    ok++;
                } else {
                    setRowStatus(i, 'fail', '✗ ' + ((resp && resp.msg) || '未知错误'));
                    fail++;
                }
            } catch (err) {
                setRowStatus(i, 'fail', '✗ ' + err.message);
                fail++;
            }

            if (i < dataRows.length - 1) await sleep(DELAY_MS);
        }

        submitting = false;
        stopBtn.disabled = true;
        startBtn.disabled = false;
        updateProgress(`完成：成功 ${ok}，失败 ${fail}${aborted ? '（已停止）' : ''}`);
    }

    /* ==================== 初始化 ==================== */
    function init() {
        injectStyle();
        panel = createPanel();
        createFab();

        panel.querySelector('.yz-close').addEventListener('click', () => {
            expanded = false;
            panel.classList.remove('open');
        });

        const fileInput = panel.querySelector('#yz-file-input');
        fileInput.addEventListener('change', async (e) => {
            const file = e.target.files[0];
            if (!file) return;

            let text;
            try {
                text = await readFileSmartly(file);
            } catch (err) {
                alert('文件读取失败：' + err.message);
                return;
            }

            csvRows = parseCSV(text);
            if (!csvRows.length) {
                alert('CSV 文件为空或解析失败');
                return;
            }
            panel.querySelector('#yz-file-info').textContent =
                `${file.name}（${csvRows.length - 1} 行数据）`;
            renderTable();
        });

        panel.querySelector('#yz-start').addEventListener('click', startSubmit);
        panel.querySelector('#yz-stop').addEventListener('click', () => {
            aborted = true;
            updateProgress('正在停止…');
        });

        console.log('[批量备注 v1.2] 已就绪，请求格式：application/x-www-form-urlencoded');
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();