// ==UserScript==
// @name         Moodle自动答题
// @namespace    moodle.auto.answer
// @version      2.0
// @description  Moodle测验自动勾选答案+自动翻页，题库本地缓存
// @match        *://courses.example.edu.cn/*
// @run-at       document-end
// @grant        none
// ==/UserScript==

(function () {
    'use strict';
    if (document.getElementById('aa-panel')) return;

    const LS_KEY = 'aa_bank_v1';
    const LS_NAME = 'aa_bank_name';
    const LS_AUTONEXT = 'aa_autonext';
    const STATE = { bank: new Map(), bankRaw: [], running: false, processed: new Set(), autoNext: false, nextTimer: null };

    function norm(s) {
        if (!s) return '';
        const m = s.match(/[\u4e00-\u9fa5A-Za-z0-9]/g);
        return m ? m.join('') : '';
    }
    function fingerprint(s) { return norm(s).slice(0, 60); }

    function parseBank(text) {
        const bank = new Map();
        const raw = [];
        const blocks = text.split(/【第\d+题】/);
        for (let i = 1; i < blocks.length; i++) {
            const lines = blocks[i].split('\n').map(l => l.trimEnd());
            let qLines = [];
            const opts = [];
            let answerLine = '';
            for (const ln of lines) {
                if (/^\s*正确答案[:：]/.test(ln)) {
                    answerLine = ln.replace(/^\s*正确答案[:：]\s*/, '');
                } else if (/^\s{2,}[A-Z]\.\s*/.test(ln)) {
                    opts.push(ln.replace(/^\s+/, ''));
                } else if (ln.trim() && !answerLine) {
                    qLines.push(ln);
                }
            }
            const qtext = qLines.join('').trim();
            if (!qtext || !answerLine) continue;
            const answers = extractAnswers(answerLine);
            const item = { qtext, opts, answers };
            raw.push(item);
            const key = fingerprint(qtext);
            if (key) bank.set(key, item);
        }
        return { bank, raw };
    }
    function extractAnswers(line) {
        let s = line
            .replace(/^The correct answers? (is|are)[:：]\s*/i, '')
            .replace(/^正确答案是[:：]\s*/, '')
            .replace(/^答案[:：]\s*/, '');
        return s.split(/[,，;；]\s*/).map(x => x.trim()).filter(Boolean);
    }
    function findBankItem(qtext) {
        const fp = fingerprint(qtext);
        if (!fp) return null;
        if (STATE.bank.has(fp)) return STATE.bank.get(fp);
        const full = norm(qtext);
        let best = null, bestLen = 0;
        for (const [, v] of STATE.bank.entries()) {
            const a = norm(v.qtext);
            const minLen = Math.min(a.length, full.length);
            if (minLen < 15) continue;
            let i = 0;
            while (i < minLen && a[i] === full[i]) i++;
            if (i >= 15 && i > bestLen) { bestLen = i; best = v; }
        }
        return best;
    }
    function getOptionRows(qDiv) {
        const rows = [];
        const candidates = qDiv.querySelectorAll('.answer > div, .answer label, .ablock .answer > div');
        const seen = new Set();
        candidates.forEach(div => {
            if (seen.has(div)) return;
            const input = div.querySelector('input[type="radio"], input[type="checkbox"]');
            if (!input) return;
            const label = div.querySelector('label') || div;
            let txt = label.textContent || '';
            txt = txt.replace(/^\s*[A-Za-z]\s*[\.\．、]\s*/, '').trim();
            rows.push({ input, label, text: txt, div });
            seen.add(div);
        });
        return rows;
    }
    function matchAndCheck(qDiv, item) {
        const rows = getOptionRows(qDiv);
        if (!rows.length) return { ok: false, reason: '无选项' };
        const isCheckbox = rows[0].input.type === 'checkbox';
        const targets = item.answers.map(a => norm(a)).filter(Boolean);

        if (!isCheckbox) {
            let best = null, bestScore = 0;
            for (const r of rows) {
                const rn = norm(r.text);
                let score = 0;
                for (const t of targets) {
                    if (!t) continue;
                    if (rn.includes(t)) score += t.length;
                    else if (t.includes(rn) && rn.length >= 6) score += rn.length;
                }
                if (score > bestScore) { bestScore = score; best = r; }
            }
            if (!best) return { ok: false, reason: '无匹配' };
            if (!best.input.checked) best.input.click();
            return { ok: true, picked: [best] };
        }

        const picked = []; const used = new Set();
        for (const t of targets) {
            let hit = null;
            for (const r of rows) {
                if (used.has(r)) continue;
                const rn = norm(r.text);
                if (rn === t || rn.includes(t) || t.includes(rn)) { hit = r; break; }
            }
            if (hit) { picked.push(hit); used.add(hit); }
        }
        if (!picked.length) return { ok: false, reason: '无匹配' };
        for (const r of picked) if (!r.input.checked) r.input.click();
        return { ok: true, picked };
    }
    function highlight(qDiv, color) {
        qDiv.style.outline = `3px solid ${color}`;
        qDiv.style.outlineOffset = '2px';
    }
    function processPage() {
        const qDivs = document.querySelectorAll('div.que');
        let handled = 0, total = 0;
        qDivs.forEach((qDiv, idx) => {
            total++;
            const id = qDiv.id || `q-${idx}`;
            if (STATE.processed.has(id)) { handled++; return; }
            const qtextEl = qDiv.querySelector('.qtext');
            if (!qtextEl) return;
            const qtext = qtextEl.textContent.trim();
            const item = findBankItem(qtext);
            if (!item) {
                highlight(qDiv, '#ff5252');
                logRow(qtext, null, '题库未找到');
                STATE.processed.add(id); return;
            }
            const res = matchAndCheck(qDiv, item);
            if (res.ok) {
                highlight(qDiv, '#4caf50');
                logRow(qtext, item, `已勾选 ${res.picked.length} 项`);
                STATE.processed.add(id); handled++;
            } else {
                highlight(qDiv, '#ff9800');
                logRow(qtext, item, '需手动: ' + res.reason);
                STATE.processed.add(id);
            }
        });
        return { handled, total };
    }
    function logRow(qtext, item, status) {
        const log = document.getElementById('aa-log');
        if (!log) return;
        const row = document.createElement('div');
        row.style.cssText = 'border-bottom:1px solid #444;padding:6px 4px;font-size:12px;line-height:1.5';
        const q = document.createElement('div'); q.style.cssText = 'color:#ddd';
        q.textContent = '题: ' + qtext.slice(0, 50) + (qtext.length > 50 ? '...' : '');
        const a = document.createElement('div'); a.style.cssText = 'color:#8bc34a';
        a.textContent = '答案: ' + (item ? item.answers.join(' / ') : '(无)');
        const s = document.createElement('div'); s.style.cssText = 'color:#ffb300';
        s.textContent = '状态: ' + status;
        row.appendChild(q); row.appendChild(a); row.appendChild(s);
        log.insertBefore(row, log.firstChild);
    }
    function findNextButton() {
        const inputs = document.querySelectorAll('input[type="submit"], button');
        for (const el of inputs) {
            const v = (el.value || el.textContent || '').trim();
            if (/^下一页|^Next page|^下一頁/i.test(v)) return el;
        }
        return null;
    }
    function tryAutoNext() {
        if (!STATE.autoNext) return;
        const { handled, total } = processPage();
        if (total === 0 || handled < total) return;
        const btn = findNextButton();
        if (btn) {
            document.getElementById('aa-status').textContent = `本页 ${handled}/${total} 完成，2秒后翻页`;
            setTimeout(() => btn.click(), 2000);
        } else {
            document.getElementById('aa-status').textContent = `本页 ${handled}/${total} 完成（已是最后一页）`;
        }
    }
    function startLoop() {
        if (STATE.running) return;
        STATE.running = true;
        document.getElementById('aa-status').textContent = '运行中';
        const tick = () => {
            if (!STATE.running) return;
            processPage();
            if (STATE.autoNext) tryAutoNext();
            setTimeout(tick, 1000);
        };
        tick();
    }
    function loadBankFromText(text, name) {
        const { bank, raw } = parseBank(text);
        STATE.bank = bank; STATE.bankRaw = raw;
        const el = document.getElementById('aa-bank-status');
        if (el) el.textContent = `题库[${name || '当前'}]: 解析 ${raw.length} 题, 去重 ${bank.size} 题`;
        try {
            localStorage.setItem(LS_KEY, text);
            if (name) localStorage.setItem(LS_NAME, name);
        } catch (e) {}
    }

    function buildUI() {
        if (document.getElementById('aa-panel')) return;
        const box = document.createElement('div');
        box.id = 'aa-panel';
        box.style.cssText = 'position:fixed;top:60px;right:16px;width:360px;max-height:80vh;background:#1e1e1e;color:#eee;border:1px solid #555;border-radius:8px;z-index:2147483647;font-family:monospace;display:flex;flex-direction:column;box-shadow:0 4px 16px rgba(0,0,0,.4)';
        box.innerHTML = `
            <div style="padding:8px 10px;background:#2d2d2d;border-bottom:1px solid #444;font-weight:bold;display:flex;justify-content:space-between">
                <span>自动答题 v2</span>
                <span id="aa-toggle" style="cursor:pointer;color:#888">[收起]</span>
            </div>
            <div id="aa-body" style="padding:10px;display:flex;flex-direction:column;gap:8px">
                <div><input type="file" id="aa-file" accept=".txt" style="width:100%;color:#ccc"></div>
                <div id="aa-bank-status" style="font-size:12px;color:#aaa">题库未加载</div>
                <label style="font-size:12px;color:#ccc;display:flex;align-items:center;gap:6px">
                    <input type="checkbox" id="aa-autonext"> 自动翻下一页（最后一页不会自动交卷）
                </label>
                <div style="display:flex;gap:6px">
                    <button id="aa-start" style="flex:1;padding:6px;background:#4caf50;color:#fff;border:0;border-radius:4px;cursor:pointer">开始</button>
                    <button id="aa-stop" style="flex:1;padding:6px;background:#666;color:#fff;border:0;border-radius:4px;cursor:pointer">停止</button>
                    <button id="aa-clear" style="flex:1;padding:6px;background:#9c27b0;color:#fff;border:0;border-radius:4px;cursor:pointer">清题库</button>
                </div>
                <div id="aa-status" style="font-size:12px;color:#8bc34a">待命</div>
                <div id="aa-log" style="max-height:50vh;overflow:auto;background:#111;padding:6px;border-radius:4px"></div>
            </div>
        `;
        document.body.appendChild(box);

        document.getElementById('aa-file').addEventListener('change', e => {
            const f = e.target.files[0]; if (!f) return;
            const r = new FileReader();
            r.onload = () => loadBankFromText(r.result, f.name);
            r.readAsText(f, 'utf-8');
        });
        document.getElementById('aa-start').addEventListener('click', () => {
            if (!STATE.bank.size) { alert('先导入题库 txt'); return; }
            startLoop();
        });
        document.getElementById('aa-stop').addEventListener('click', () => {
            STATE.running = false;
            document.getElementById('aa-status').textContent = '已停止';
        });
        document.getElementById('aa-clear').addEventListener('click', () => {
            localStorage.removeItem(LS_KEY); localStorage.removeItem(LS_NAME);
            STATE.bank = new Map(); STATE.bankRaw = [];
            document.getElementById('aa-bank-status').textContent = '题库已清空';
        });
        document.getElementById('aa-toggle').addEventListener('click', () => {
            const body = document.getElementById('aa-body');
            const t = document.getElementById('aa-toggle');
            if (body.style.display === 'none') { body.style.display = 'flex'; t.textContent = '[收起]'; }
            else { body.style.display = 'none'; t.textContent = '[展开]'; }
        });
        const cb = document.getElementById('aa-autonext');
        cb.checked = localStorage.getItem(LS_AUTONEXT) === '1';
        STATE.autoNext = cb.checked;
        cb.addEventListener('change', () => {
            STATE.autoNext = cb.checked;
            localStorage.setItem(LS_AUTONEXT, cb.checked ? '1' : '0');
        });

        const cached = localStorage.getItem(LS_KEY);
        const cachedName = localStorage.getItem(LS_NAME) || '已缓存';
        if (cached) {
            loadBankFromText(cached, cachedName);
            startLoop();
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', buildUI);
    } else {
        buildUI();
    }
})();
