(function () {
  'use strict';

  const {
    DIFFICULTY_META,
    getTopology,
    solveExact,
    generatePuzzle,
    getSmartHint,
    findConflicts
  } = window.SudokuEngine;

  const STORAGE_KEY = 'sudoku_studio_prefs_v1';

  const state = {
    size: 9,
    difficulty: 'medium',
    actualDifficulty: 'medium',
    symmetry: 'central',
    theme: 'paper',
    cfgConflicts: true,
    cfgPeers: true,
    cfgSameDigit: true,
    cfgAutoClearNotes: true,

    puzzle: [],
    solution: [],
    grid: [],
    notes: [],
    history: [],
    clues: 0,

    selectedIdx: -1,
    notesMode: false,
    mistakes: 0,
    seconds: 0,
    isPaused: false,
    isSolved: false,
    timerId: null,

    printPerPage: 4
  };

  // DOM 引用
  const elBoard = document.getElementById('sudoku-board');
  const elNumpad = document.getElementById('numpad');
  const elBadgeDiff = document.getElementById('badge-difficulty');
  const elBadgeClues = document.getElementById('badge-clues');
  const elBadgeGuess = document.getElementById('badge-guess-note');
  const elMistakes = document.getElementById('mistake-count');
  const elTimer = document.getElementById('timer-display');
  const elPauseIcon = document.getElementById('pause-icon');
  const elPauseOverlay = document.getElementById('pause-overlay');
  const elHintBanner = document.getElementById('hint-banner');
  const elHintText = document.getElementById('hint-text');
  const elNotesBtn = document.getElementById('btn-notes');
  const elNotesState = document.getElementById('notes-state');

  function loadPrefs() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const prefs = JSON.parse(raw);
      if (prefs.size === 4 || prefs.size === 9) state.size = prefs.size;
      if (DIFFICULTY_META[prefs.difficulty]) state.difficulty = prefs.difficulty;
      if (['central', 'horizontal', 'none'].includes(prefs.symmetry)) state.symmetry = prefs.symmetry;
      if (['paper', 'eyecare', 'dark'].includes(prefs.theme)) state.theme = prefs.theme;
      if (typeof prefs.cfgConflicts === 'boolean') state.cfgConflicts = prefs.cfgConflicts;
      if (typeof prefs.cfgPeers === 'boolean') state.cfgPeers = prefs.cfgPeers;
      if (typeof prefs.cfgSameDigit === 'boolean') state.cfgSameDigit = prefs.cfgSameDigit;
      if (typeof prefs.cfgAutoClearNotes === 'boolean') state.cfgAutoClearNotes = prefs.cfgAutoClearNotes;
      if ([1, 2, 4, 6, 8, 9].includes(prefs.printPerPage)) state.printPerPage = prefs.printPerPage;
    } catch (_) {
      // 忽略本地存储异常
    }
  }

  function savePrefs() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        size: state.size,
        difficulty: state.difficulty,
        symmetry: state.symmetry,
        theme: state.theme,
        cfgConflicts: state.cfgConflicts,
        cfgPeers: state.cfgPeers,
        cfgSameDigit: state.cfgSameDigit,
        cfgAutoClearNotes: state.cfgAutoClearNotes,
        printPerPage: state.printPerPage
      }));
    } catch (_) {
      // 忽略
    }
  }

  function applyPrefsToUI() {
    document.body.setAttribute('data-theme', state.theme);
    document.getElementById('cfg-symmetry').value = state.symmetry;
    document.getElementById('cfg-theme').value = state.theme;
    document.getElementById('cfg-conflicts').checked = state.cfgConflicts;
    document.getElementById('cfg-peers').checked = state.cfgPeers;
    document.getElementById('cfg-same-digit').checked = state.cfgSameDigit;
    document.getElementById('cfg-auto-clear-notes').checked = state.cfgAutoClearNotes;

    document.querySelectorAll('[data-size]').forEach(btn => {
      btn.classList.toggle('active', Number(btn.dataset.size) === state.size);
    });
    document.querySelectorAll('[data-diff]').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.diff === state.difficulty);
    });
    document.querySelectorAll('#print-per-page-group [data-per-page]').forEach(btn => {
      btn.classList.toggle('active', Number(btn.dataset.perPage) === state.printPerPage);
    });
  }

  function formatTime(sec) {
    const m = String(Math.floor(sec / 60)).padStart(2, '0');
    const s = String(sec % 60).padStart(2, '0');
    return `${m}:${s}`;
  }

  function startTimer() {
    stopTimer();
    state.timerId = setInterval(() => {
      if (!state.isPaused && !state.isSolved) {
        state.seconds++;
        elTimer.textContent = formatTime(state.seconds);
      }
    }, 1000);
  }

  function stopTimer() {
    if (state.timerId) {
      clearInterval(state.timerId);
      state.timerId = null;
    }
  }

  function startNewGame() {
    const generated = generatePuzzle(state.size, state.difficulty, state.symmetry);
    loadPuzzleData(generated.puzzle, generated.solution, generated.difficulty, generated.clues);
  }

  function loadPuzzleData(puzzle, solution, actualDiff, cluesCount) {
    state.puzzle = puzzle.slice();
    state.solution = solution.slice();
    state.grid = puzzle.slice();
    state.notes = new Array(puzzle.length).fill(0);
    state.history = [];
    state.actualDifficulty = actualDiff || state.difficulty;
    state.clues = cluesCount ?? puzzle.filter(v => v !== 0).length;

    state.selectedIdx = -1;
    state.mistakes = 0;
    state.seconds = 0;
    state.isPaused = false;
    state.isSolved = false;

    elHintBanner.classList.add('hidden');
    elPauseOverlay.classList.add('hidden');
    elPauseIcon.textContent = '⏸';
    elTimer.textContent = '00:00';
    elMistakes.textContent = '0';

    updateStatusBadges();
    renderBoard();
    renderNumpad();
    startTimer();
  }

  function updateStatusBadges() {
    const meta = DIFFICULTY_META[state.actualDifficulty] || DIFFICULTY_META[state.difficulty];
    elBadgeDiff.textContent = meta.label;
    elBadgeDiff.className = `badge badge-${meta.key}`;
    elBadgeClues.textContent = `已知数: ${state.clues}`;
    elBadgeGuess.classList.toggle('hidden', !meta.guess);
  }

  function pushHistory() {
    state.history.push({
      grid: state.grid.slice(),
      notes: state.notes.slice()
    });
    if (state.history.length > 100) state.history.shift();
  }

  function renderBoard() {
    const size = state.size;
    const boxSize = size === 4 ? 2 : 3;
    const topo = getTopology(size);

    elBoard.className = `sudoku-board size-${size}`;
    elBoard.innerHTML = '';

    const conflicts = state.cfgConflicts ? findConflicts(state.grid, size) : new Set();
    const sel = state.selectedIdx;
    const selVal = sel >= 0 ? state.grid[sel] : 0;
    const selPeers = sel >= 0 ? new Set(topo.peers[sel]) : new Set();

    for (let i = 0; i < topo.total; i++) {
      const r = topo.rowOf[i];
      const c = topo.colOf[i];
      const cell = document.createElement('div');
      cell.className = 'cell';
      cell.dataset.idx = String(i);

      if (c % boxSize === boxSize - 1 && c !== size - 1) cell.classList.add('box-right');
      if (r % boxSize === boxSize - 1 && r !== size - 1) cell.classList.add('box-bottom');
      if (c === size - 1) cell.classList.add('last-col');
      if (r === size - 1) cell.classList.add('last-row');

      const isGiven = state.puzzle[i] !== 0;
      const val = state.grid[i];

      if (isGiven) cell.classList.add('given');
      else if (val !== 0) cell.classList.add('user-val');

      if (i === sel) {
        cell.classList.add('selected');
      } else {
        if (state.cfgSameDigit && selVal !== 0 && val === selVal) {
          cell.classList.add('same-digit');
        } else if (state.cfgPeers && selPeers.has(i)) {
          cell.classList.add('peer');
        }
      }

      if (conflicts.has(i)) {
        cell.classList.add('conflict');
      }

      if (val !== 0) {
        cell.textContent = String(val);
      } else if (state.notes[i] !== 0) {
        const notesGrid = document.createElement('div');
        notesGrid.className = 'notes-grid';
        for (let d = 1; d <= size; d++) {
          const span = document.createElement('span');
          span.className = 'note-num';
          if (state.notes[i] & (1 << (d - 1))) {
            span.textContent = String(d);
          }
          notesGrid.appendChild(span);
        }
        cell.appendChild(notesGrid);
      }

      elBoard.appendChild(cell);
    }
  }

  function renderNumpad() {
    const size = state.size;
    elNumpad.className = `numpad size-${size}`;
    elNumpad.innerHTML = '';

    const counts = new Array(size + 1).fill(0);
    for (const v of state.grid) {
      if (v > 0) counts[v]++;
    }

    for (let d = 1; d <= size; d++) {
      const rem = Math.max(0, size - counts[d]);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'num-btn' + (rem === 0 ? ' completed' : '');
      btn.dataset.digit = String(d);
      btn.innerHTML = `<span>${d}</span><span class="num-rem">余 ${rem}</span>`;
      elNumpad.appendChild(btn);
    }
  }

  function inputDigit(d) {
    if (state.isPaused || state.isSolved || state.selectedIdx < 0) return;
    const idx = state.selectedIdx;
    if (state.puzzle[idx] !== 0) return;

    elHintBanner.classList.add('hidden');

    if (state.notesMode) {
      if (state.grid[idx] !== 0) return;
      pushHistory();
      const bit = 1 << (d - 1);
      state.notes[idx] ^= bit;
      renderBoard();
      return;
    }

    if (state.grid[idx] === d) return;
    pushHistory();
    state.grid[idx] = d;
    state.notes[idx] = 0;

    if (state.cfgAutoClearNotes) {
      const topo = getTopology(state.size);
      const bit = 1 << (d - 1);
      for (const p of topo.peers[idx]) {
        state.notes[p] &= ~bit;
      }
    }

    // 检查是否产生规则冲突
    const conflicts = findConflicts(state.grid, state.size);
    if (conflicts.has(idx)) {
      state.mistakes++;
      elMistakes.textContent = String(state.mistakes);
    }

    renderBoard();
    renderNumpad();
    checkWin();
  }

  function eraseSelected() {
    if (state.isPaused || state.isSolved || state.selectedIdx < 0) return;
    const idx = state.selectedIdx;
    if (state.puzzle[idx] !== 0) return;
    if (state.grid[idx] === 0 && state.notes[idx] === 0) return;

    pushHistory();
    state.grid[idx] = 0;
    state.notes[idx] = 0;
    renderBoard();
    renderNumpad();
  }

  function undo() {
    if (state.isPaused || state.isSolved || state.history.length === 0) return;
    const prev = state.history.pop();
    state.grid = prev.grid;
    state.notes = prev.notes;
    renderBoard();
    renderNumpad();
  }

  function toggleNotesMode() {
    state.notesMode = !state.notesMode;
    elNotesBtn.classList.toggle('active', state.notesMode);
    elNotesState.textContent = state.notesMode ? '开' : '关';
  }

  function fillAutoNotes() {
    if (state.isPaused || state.isSolved) return;
    const topo = getTopology(state.size);
    pushHistory();
    for (let i = 0; i < topo.total; i++) {
      if (state.grid[i] !== 0) {
        state.notes[i] = 0;
        continue;
      }
      let used = 0;
      for (const p of topo.peers[i]) {
        if (state.grid[p] !== 0) used |= 1 << (state.grid[p] - 1);
      }
      state.notes[i] = topo.allMask & ~used;
    }
    renderBoard();
  }

  function showHint() {
    if (state.isPaused || state.isSolved) return;
    const hint = getSmartHint(state.grid, state.solution, state.size);
    if (!hint) return;

    pushHistory();
    state.selectedIdx = hint.idx;
    state.grid[hint.idx] = hint.digit;
    state.notes[hint.idx] = 0;

    if (state.cfgAutoClearNotes) {
      const topo = getTopology(state.size);
      const bit = 1 << (hint.digit - 1);
      for (const p of topo.peers[hint.idx]) {
        state.notes[p] &= ~bit;
      }
    }

    elHintText.textContent = hint.message;
    elHintBanner.classList.remove('hidden');
    renderBoard();
    renderNumpad();
    checkWin();
  }

  function resetCurrentPuzzle() {
    if (state.isPaused) return;
    loadPuzzleData(state.puzzle, state.solution, state.actualDifficulty, state.clues);
  }

  function checkWin() {
    const total = state.size * state.size;
    for (let i = 0; i < total; i++) {
      if (state.grid[i] === 0) return;
    }
    if (findConflicts(state.grid, state.size).size > 0) return;

    state.isSolved = true;
    stopTimer();
    const meta = DIFFICULTY_META[state.actualDifficulty] || DIFFICULTY_META[state.difficulty];
    document.getElementById('win-summary').textContent =
      `${state.size}×${state.size} · ${meta.label} | 用时 ${formatTime(state.seconds)} | 冲突次数 ${state.mistakes}`;
    document.getElementById('win-modal').classList.remove('hidden');
  }

  // ==================== 打印弹窗与 A4 排版 ====================
  function updatePrintPreserveTip() {
    const pages = Math.max(1, Math.min(20, Number(document.getElementById('print-pages').value) || 1));
    const total = state.printPerPage * pages;
    const extra = Math.max(0, total - 1);
    document.getElementById('print-preserve-tip').innerHTML =
      `当前屏幕上的数独将作为<strong>第 1 题</strong>保留，其余 <strong>${extra}</strong> 题将在点击打印时自动生成（共 ${total} 题，${pages} 页）。`;
  }

  function buildPrintBoardHTML(grid, size, isAnswer, givenPuzzle) {
    const boxSize = size === 4 ? 2 : 3;
    let html = `<div class="print-board size-${size}${isAnswer ? ' answer-board' : ''}">`;
    for (let i = 0; i < grid.length; i++) {
      const r = Math.floor(i / size);
      const c = i % size;
      const classes = ['print-cell'];
      if (c % boxSize === boxSize - 1 && c !== size - 1) classes.push('box-right');
      if (r % boxSize === boxSize - 1 && r !== size - 1) classes.push('box-bottom');
      if (c === size - 1) classes.push('last-col');
      if (r === size - 1) classes.push('last-row');
      if (isAnswer && givenPuzzle) {
        classes.push(givenPuzzle[i] !== 0 ? 'is-given' : 'is-answer');
      }
      const val = grid[i] !== 0 ? grid[i] : '';
      html += `<div class="${classes.join(' ')}">${val}</div>`;
    }
    html += '</div>';
    return html;
  }

  function renderPrintArea(items, opts) {
    const printArea = document.getElementById('print-area');
    const pagesHtml = [];

    for (let p = 0; p < opts.pages; p++) {
      const slice = items.slice(p * opts.perPage, (p + 1) * opts.perPage);
      const studentBar = opts.studentBar
        ? `<div class="print-student-info"><span>姓名：_________</span><span>日期：_________</span><span>用时：______</span></div>`
        : '';

      let gridHtml = '';
      slice.forEach((item, idx) => {
        const num = p * opts.perPage + idx + 1;
        const metaLabel = (DIFFICULTY_META[item.difficulty] || DIFFICULTY_META[state.difficulty]).label;
        const metaHtml = opts.showMeta
          ? `<div class="print-item-meta">第 ${num} 题 · ${item.size}×${item.size} · ${metaLabel}</div>`
          : '';
        gridHtml += `<div class="print-item">${metaHtml}${buildPrintBoardHTML(item.puzzle, item.size, false, null)}</div>`;
      });

      pagesHtml.push(`
        <section class="print-page">
          <div class="print-header">
            <h2 class="print-title">${escapeHtml(opts.title)}</h2>
            ${studentBar}
          </div>
          <div class="print-grid per-${opts.perPage}">
            ${gridHtml}
          </div>
        </section>
      `);
    }

    if (opts.includeAnswers) {
      const ansPerPage = 16;
      const ansPages = Math.ceil(items.length / ansPerPage);
      for (let ap = 0; ap < ansPages; ap++) {
        const slice = items.slice(ap * ansPerPage, (ap + 1) * ansPerPage);
        let ansGrid = '';
        slice.forEach((item, idx) => {
          const num = ap * ansPerPage + idx + 1;
          ansGrid += `<div class="print-item"><div class="print-item-meta">第 ${num} 题答案</div>${buildPrintBoardHTML(item.solution, item.size, true, item.puzzle)}</div>`;
        });
        pagesHtml.push(`
          <section class="print-page">
            <div class="print-header">
              <h2 class="print-title">${escapeHtml(opts.title)} · 参考答案</h2>
              <div class="print-student-info"><span>第 ${ap + 1} / ${ansPages} 页</span></div>
            </div>
            <div class="answer-grid">${ansGrid}</div>
          </section>
        `);
      }
    }

    printArea.innerHTML = pagesHtml.join('');
  }

  function escapeHtml(str) {
    return str.replace(/[&<>"']/g, ch => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    }[ch]));
  }

  function generateAndPrint() {
    const pages = Math.max(1, Math.min(20, Number(document.getElementById('print-pages').value) || 1));
    const perPage = state.printPerPage;
    const totalNeeded = pages * perPage;
    const title = document.getElementById('print-title').value.trim() || '数独专项练习';
    const studentBar = document.getElementById('print-student-bar').checked;
    const showMeta = document.getElementById('print-show-meta').checked;
    const includeAnswers = document.getElementById('print-include-answers').checked;

    const btnConfirm = document.getElementById('btn-confirm-print');
    const progWrap = document.getElementById('print-progress-wrap');
    const progFill = document.getElementById('print-progress-fill');
    const progText = document.getElementById('print-progress-text');

    btnConfirm.disabled = true;
    progWrap.classList.remove('hidden');

    // 第 1 题保留当前屏幕上的题目
    const items = [{
      size: state.size,
      difficulty: state.actualDifficulty,
      puzzle: state.puzzle.slice(),
      solution: state.solution.slice()
    }];

    function step() {
      if (items.length < totalNeeded) {
        const gen = generatePuzzle(state.size, state.difficulty, state.symmetry);
        items.push({
          size: gen.size,
          difficulty: gen.difficulty,
          puzzle: gen.puzzle,
          solution: gen.solution
        });
        const pct = Math.round((items.length / totalNeeded) * 100);
        progFill.style.width = `${pct}%`;
        progText.textContent = `正在生成第 ${items.length} / ${totalNeeded} 题...`;
        setTimeout(step, 0);
        return;
      }

      renderPrintArea(items, { pages, perPage, title, studentBar, showMeta, includeAnswers });
      btnConfirm.disabled = false;
      progWrap.classList.add('hidden');
      progFill.style.width = '0%';
      document.getElementById('print-modal').classList.add('hidden');

      setTimeout(() => {
        window.print();
      }, 60);
    }

    progFill.style.width = `${Math.round((1 / totalNeeded) * 100)}%`;
    progText.textContent = `已保留第 1 题，准备生成共 ${totalNeeded} 题...`;
    setTimeout(step, 20);
  }

  // ==================== 事件绑定 ====================
  function bindEvents() {
    // 尺寸切换
    document.querySelectorAll('[data-size]').forEach(btn => {
      btn.addEventListener('click', () => {
        const newSize = Number(btn.dataset.size);
        if (newSize === state.size) return;
        state.size = newSize;
        savePrefs();
        applyPrefsToUI();
        startNewGame();
      });
    });

    // 难度切换
    document.querySelectorAll('[data-diff]').forEach(btn => {
      btn.addEventListener('click', () => {
        const newDiff = btn.dataset.diff;
        if (newDiff === state.difficulty) return;
        state.difficulty = newDiff;
        savePrefs();
        applyPrefsToUI();
        startNewGame();
      });
    });

    document.getElementById('btn-new-game').addEventListener('click', startNewGame);

    // 棋盘点击选中
    elBoard.addEventListener('click', e => {
      const cell = e.target.closest('.cell');
      if (!cell || state.isPaused) return;
      state.selectedIdx = Number(cell.dataset.idx);
      renderBoard();
    });

    // 数字键盘
    elNumpad.addEventListener('click', e => {
      const btn = e.target.closest('.num-btn');
      if (!btn) return;
      inputDigit(Number(btn.dataset.digit));
    });

    // 工具栏
    document.getElementById('btn-undo').addEventListener('click', undo);
    document.getElementById('btn-erase').addEventListener('click', eraseSelected);
    elNotesBtn.addEventListener('click', toggleNotesMode);
    document.getElementById('btn-auto-notes').addEventListener('click', fillAutoNotes);
    document.getElementById('btn-hint').addEventListener('click', showHint);
    document.getElementById('btn-reset').addEventListener('click', resetCurrentPuzzle);

    // 暂停/继续
    document.getElementById('btn-pause').addEventListener('click', () => {
      if (state.isSolved) return;
      state.isPaused = !state.isPaused;
      elPauseOverlay.classList.toggle('hidden', !state.isPaused);
      elPauseIcon.textContent = state.isPaused ? '▶' : '⏸';
    });
    document.getElementById('btn-resume').addEventListener('click', () => {
      state.isPaused = false;
      elPauseOverlay.classList.add('hidden');
      elPauseIcon.textContent = '⏸';
    });

    // 配置项
    document.getElementById('cfg-symmetry').addEventListener('change', e => {
      state.symmetry = e.target.value;
      savePrefs();
    });
    document.getElementById('cfg-theme').addEventListener('change', e => {
      state.theme = e.target.value;
      document.body.setAttribute('data-theme', state.theme);
      savePrefs();
    });
    document.getElementById('cfg-conflicts').addEventListener('change', e => {
      state.cfgConflicts = e.target.checked;
      savePrefs();
      renderBoard();
    });
    document.getElementById('cfg-peers').addEventListener('change', e => {
      state.cfgPeers = e.target.checked;
      savePrefs();
      renderBoard();
    });
    document.getElementById('cfg-same-digit').addEventListener('change', e => {
      state.cfgSameDigit = e.target.checked;
      savePrefs();
      renderBoard();
    });
    document.getElementById('cfg-auto-clear-notes').addEventListener('change', e => {
      state.cfgAutoClearNotes = e.target.checked;
      savePrefs();
    });

    // 胜利弹窗
    document.getElementById('btn-win-close').addEventListener('click', () => {
      document.getElementById('win-modal').classList.add('hidden');
    });
    document.getElementById('btn-win-next').addEventListener('click', () => {
      document.getElementById('win-modal').classList.add('hidden');
      startNewGame();
    });

    // 打印弹窗
    document.getElementById('btn-open-print').addEventListener('click', () => {
      updatePrintPreserveTip();
      document.getElementById('print-modal').classList.remove('hidden');
    });
    document.querySelectorAll('#print-per-page-group [data-per-page]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.printPerPage = Number(btn.dataset.perPage);
        savePrefs();
        applyPrefsToUI();
        updatePrintPreserveTip();
      });
    });
    document.getElementById('print-pages').addEventListener('input', updatePrintPreserveTip);
    document.getElementById('btn-confirm-print').addEventListener('click', generateAndPrint);

    // 导入/导出弹窗
    document.getElementById('btn-io-modal').addEventListener('click', () => {
      document.getElementById('io-textarea').value = state.puzzle.join('');
      document.getElementById('io-error').classList.add('hidden');
      document.getElementById('io-modal').classList.remove('hidden');
    });
    document.getElementById('btn-copy-puzzle').addEventListener('click', () => {
      const ta = document.getElementById('io-textarea');
      ta.select();
      if (navigator.clipboard) navigator.clipboard.writeText(ta.value).catch(() => {});
    });
    document.getElementById('btn-import-puzzle').addEventListener('click', () => {
      const raw = document.getElementById('io-textarea').value.replace(/\s+/g, '').replace(/\./g, '0');
      const errEl = document.getElementById('io-error');
      if (raw.length !== 16 && raw.length !== 81) {
        errEl.textContent = '长度必须为 16 位 (4×4) 或 81 位 (9×9)';
        errEl.classList.remove('hidden');
        return;
      }
      const importSize = raw.length === 16 ? 4 : 9;
      const arr = [];
      for (const ch of raw) {
        const n = Number(ch);
        if (!Number.isInteger(n) || n < 0 || n > importSize) {
          errEl.textContent = `包含无效字符，4×4 仅允许 0-4，9×9 仅允许 0-9`;
          errEl.classList.remove('hidden');
          return;
        }
        arr.push(n);
      }
      const check = solveExact(arr, importSize, 2, false);
      if (check.count === 0) {
        errEl.textContent = '该题面无解，请检查输入';
        errEl.classList.remove('hidden');
        return;
      }
      if (check.count > 1) {
        errEl.textContent = '提示：该题面存在多个解（已为您加载第一组解）';
        errEl.classList.remove('hidden');
      } else {
        document.getElementById('io-modal').classList.add('hidden');
      }
      state.size = importSize;
      savePrefs();
      applyPrefsToUI();
      loadPuzzleData(arr, check.solution, state.difficulty, arr.filter(v => v !== 0).length);
    });

    // 通用关闭弹窗按钮
    document.querySelectorAll('[data-close]').forEach(btn => {
      btn.addEventListener('click', () => {
        document.getElementById(btn.dataset.close).classList.add('hidden');
      });
    });

    // 键盘快捷键
    document.addEventListener('keydown', e => {
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT') return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        undo();
        return;
      }
      if (e.key.toLowerCase() === 'n') {
        toggleNotesMode();
        return;
      }
      if (e.key === 'Backspace' || e.key === 'Delete' || e.key === '0') {
        eraseSelected();
        return;
      }
      const num = Number(e.key);
      if (Number.isInteger(num) && num >= 1 && num <= state.size) {
        inputDigit(num);
        return;
      }
      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
        e.preventDefault();
        const size = state.size;
        let idx = state.selectedIdx < 0 ? 0 : state.selectedIdx;
        let r = Math.floor(idx / size);
        let c = idx % size;
        if (e.key === 'ArrowUp') r = (r - 1 + size) % size;
        if (e.key === 'ArrowDown') r = (r + 1) % size;
        if (e.key === 'ArrowLeft') c = (c - 1 + size) % size;
        if (e.key === 'ArrowRight') c = (c + 1) % size;
        state.selectedIdx = r * size + c;
        renderBoard();
      }
    });
  }

  // 初始化
  loadPrefs();
  applyPrefsToUI();
  bindEvents();
  startNewGame();
})();
