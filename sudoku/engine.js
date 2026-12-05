/**
 * 数独核心引擎 (4x4 & 9x9)
 * 包含：唯一解精确求解器 (位运算 + MRV)、人类逻辑分级求解器、对称/随机挖洞生成器、智能提示
 */
(function (global) {
  'use strict';

  const DIFFICULTY_META = {
    easy: { key: 'easy', label: '简单', desc: '仅需唯一余数与基础排除，轻松上手', guess: false },
    medium: { key: 'medium', label: '中等', desc: '需要区块排除与显性数对，无需猜测', guess: false },
    hard: { key: 'hard', label: '困难（不猜）', desc: '需数对/三数组/X-Wing/XY-Wing等高阶逻辑，纯推理可解', guess: false },
    extreme: { key: 'extreme', label: '极难（需猜测）', desc: '唯一解保证，但超越常规纯逻辑，可能需要分支试错与猜测', guess: true }
  };

  // 预计算不同尺寸的拓扑结构
  const TOPOLOGY = {};

  function getTopology(size) {
    if (TOPOLOGY[size]) return TOPOLOGY[size];
    const boxSize = size === 4 ? 2 : 3;
    const total = size * size;
    const allMask = (1 << size) - 1; // 4x4 -> 0b1111, 9x9 -> 0b111111111

    const rowOf = new Uint8Array(total);
    const colOf = new Uint8Array(total);
    const boxOf = new Uint8Array(total);
    const rows = Array.from({ length: size }, () => []);
    const cols = Array.from({ length: size }, () => []);
    const boxes = Array.from({ length: size }, () => []);
    const peers = Array.from({ length: total }, () => []);
    const peerMask = Array.from({ length: total }, () => new Set());

    for (let i = 0; i < total; i++) {
      const r = Math.floor(i / size);
      const c = i % size;
      const b = Math.floor(r / boxSize) * boxSize + Math.floor(c / boxSize);
      rowOf[i] = r;
      colOf[i] = c;
      boxOf[i] = b;
      rows[r].push(i);
      cols[c].push(i);
      boxes[b].push(i);
    }

    for (let i = 0; i < total; i++) {
      const r = rowOf[i];
      const c = colOf[i];
      const b = boxOf[i];
      const set = peerMask[i];
      for (const idx of rows[r]) if (idx !== i) set.add(idx);
      for (const idx of cols[c]) if (idx !== i) set.add(idx);
      for (const idx of boxes[b]) if (idx !== i) set.add(idx);
      peers[i] = Array.from(set);
    }

    const units = [
      ...rows.map((cells, id) => ({ type: 'row', id, cells })),
      ...cols.map((cells, id) => ({ type: 'col', id, cells })),
      ...boxes.map((cells, id) => ({ type: 'box', id, cells }))
    ];

    TOPOLOGY[size] = { size, boxSize, total, allMask, rowOf, colOf, boxOf, rows, cols, boxes, peers, units };
    return TOPOLOGY[size];
  }

  function shuffle(arr) {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = arr[i];
      arr[i] = arr[j];
      arr[j] = tmp;
    }
    return arr;
  }

  function popcount(mask) {
    let c = 0;
    while (mask) {
      mask &= mask - 1;
      c++;
    }
    return c;
  }

  function maskToDigits(mask, size) {
    const res = [];
    for (let d = 1; d <= size; d++) {
      if (mask & (1 << (d - 1))) res.push(d);
    }
    return res;
  }

  function firstDigit(mask) {
    let d = 1;
    while ((mask & 1) === 0) {
      mask >>= 1;
      d++;
    }
    return d;
  }

  /**
   * 精确求解 / 统计解的数量（最多统计到 limit）
   */
  function solveExact(grid, size, limit = 1, randomize = false) {
    const topo = getTopology(size);
    const { total, allMask, rowOf, colOf, boxOf } = topo;
    const board = new Uint8Array(grid);
    const rowMask = new Uint16Array(size);
    const colMask = new Uint16Array(size);
    const boxMask = new Uint16Array(size);

    for (let i = 0; i < total; i++) {
      const v = board[i];
      if (v !== 0) {
        const bit = 1 << (v - 1);
        const r = rowOf[i], c = colOf[i], b = boxOf[i];
        if ((rowMask[r] & bit) || (colMask[c] & bit) || (boxMask[b] & bit)) {
          return { count: 0, solution: null };
        }
        rowMask[r] |= bit;
        colMask[c] |= bit;
        boxMask[b] |= bit;
      }
    }

    let count = 0;
    let firstSolution = null;

    function backtrack() {
      if (count >= limit) return;

      // MRV: 找候选数最少的空格
      let bestIdx = -1;
      let bestCand = 0;
      let bestCount = size + 1;

      for (let i = 0; i < total; i++) {
        if (board[i] !== 0) continue;
        const used = rowMask[rowOf[i]] | colMask[colOf[i]] | boxMask[boxOf[i]];
        const cand = allMask & ~used;
        const cnt = popcount(cand);
        if (cnt === 0) return; // 死胡同
        if (cnt < bestCount) {
          bestCount = cnt;
          bestCand = cand;
          bestIdx = i;
          if (cnt === 1) break;
        }
      }

      if (bestIdx === -1) {
        count++;
        if (!firstSolution) firstSolution = Array.from(board);
        return;
      }

      const r = rowOf[bestIdx], c = colOf[bestIdx], b = boxOf[bestIdx];
      let digits = maskToDigits(bestCand, size);
      if (randomize && digits.length > 1) digits = shuffle(digits);

      for (let k = 0; k < digits.length; k++) {
        const d = digits[k];
        const bit = 1 << (d - 1);
        board[bestIdx] = d;
        rowMask[r] |= bit;
        colMask[c] |= bit;
        boxMask[b] |= bit;

        backtrack();

        board[bestIdx] = 0;
        rowMask[r] &= ~bit;
        colMask[c] &= ~bit;
        boxMask[b] &= ~bit;

        if (count >= limit) return;
      }
    }

    backtrack();
    return { count, solution: firstSolution };
  }

  function countSolutions(grid, size, limit = 2) {
    return solveExact(grid, size, limit, false).count;
  }

  /**
   * 生成随机完整终盘
   */
  function generateFullBoard(size) {
    const topo = getTopology(size);
    const { boxSize, total } = topo;
    const grid = new Uint8Array(total);

    if (size === 9) {
      // 9x9 对角线上的 3 个宫互不干扰，先随机填满以加速
      for (let k = 0; k < boxSize; k++) {
        const boxIdx = k * boxSize + k;
        const digits = shuffle(Array.from({ length: size }, (_, idx) => idx + 1));
        const cells = topo.boxes[boxIdx];
        for (let i = 0; i < cells.length; i++) {
          grid[cells[i]] = digits[i];
        }
      }
    }

    const res = solveExact(grid, size, 1, true);
    if (res.solution) return res.solution;
    return solveExact(new Uint8Array(total), size, 1, true).solution;
  }

  /**
   * 人类逻辑求解器
   * maxTier: 'easy' | 'medium' | 'hard'
   * 返回 { solved, grid, maxTechniqueLevel, steps }
   * level:
   *   1 = Naked Single / Hidden Single (4x4 easy 仅 Naked Single)
   *   2 = Pointing / Box-Line / Naked Pair (4x4 medium 含 Hidden Single)
   *   3 = Naked Triple / Hidden Pair / Hidden Triple / X-Wing / Swordfish / XY-Wing
   */
  function solveByLogic(initialGrid, size, maxTier = 'hard', recordFirstStep = false) {
    const topo = getTopology(size);
    const { total, allMask, rowOf, colOf, boxOf, rows, cols, boxes, peers, units } = topo;
    const board = new Uint8Array(initialGrid);
    const cands = new Uint16Array(total);

    // 初始化候选数
    for (let i = 0; i < total; i++) {
      if (board[i] === 0) cands[i] = allMask;
    }
    for (let i = 0; i < total; i++) {
      if (board[i] !== 0) {
        const bit = 1 << (board[i] - 1);
        for (const p of peers[i]) cands[p] &= ~bit;
      }
    }

    const tierLimit = maxTier === 'easy' ? 1 : (maxTier === 'medium' ? 2 : 3);
    let maxLevelUsed = 0;
    let firstHint = null;

    function place(idx, d, level, reason) {
      board[idx] = d;
      cands[idx] = 0;
      const bit = 1 << (d - 1);
      for (const p of peers[idx]) {
        cands[p] &= ~bit;
      }
      if (level > maxLevelUsed) maxLevelUsed = level;
      if (recordFirstStep && !firstHint) {
        firstHint = { idx, digit: d, level, reason };
      }
    }

    function unitLabel(u) {
      if (u.type === 'row') return `第${u.id + 1}行`;
      if (u.type === 'col') return `第${u.id + 1}列`;
      return `第${u.id + 1}宫`;
    }

    let progress = true;
    while (progress) {
      progress = false;

      // 检查是否已全部填完或出现无解空格
      let emptyCount = 0;
      for (let i = 0; i < total; i++) {
        if (board[i] === 0) {
          if (cands[i] === 0) return { solved: false, grid: Array.from(board), maxLevelUsed, firstHint };
          emptyCount++;
        }
      }
      if (emptyCount === 0) {
        return { solved: true, grid: Array.from(board), maxLevelUsed, firstHint };
      }

      // 1. Naked Single (唯一余数)
      for (let i = 0; i < total; i++) {
        if (board[i] === 0 && popcount(cands[i]) === 1) {
          const d = firstDigit(cands[i]);
          place(i, d, 1, `第${rowOf[i] + 1}行第${colOf[i] + 1}列：唯一余数 ${d}`);
          progress = true;
          if (recordFirstStep) return { solved: false, grid: Array.from(board), maxLevelUsed, firstHint };
          break;
        }
      }
      if (progress) continue;

      // 2. Hidden Single (隐性唯一)
      // 4x4 的 easy 难度限制仅用 Naked Single，让 medium 用 Hidden Single
      const hiddenSingleLevel = size === 4 ? 2 : 1;
      if (hiddenSingleLevel <= tierLimit) {
        let foundHS = false;
        for (const u of units) {
          for (let d = 1; d <= size; d++) {
            const bit = 1 << (d - 1);
            let target = -1;
            let cnt = 0;
            for (const idx of u.cells) {
              if (board[idx] === 0 && (cands[idx] & bit)) {
                target = idx;
                cnt++;
                if (cnt > 1) break;
              }
            }
            if (cnt === 1) {
              place(target, d, hiddenSingleLevel, `${unitLabel(u)}中数字 ${d} 只有第${rowOf[target] + 1}行第${colOf[target] + 1}列可填`);
              foundHS = true;
              progress = true;
              if (recordFirstStep) return { solved: false, grid: Array.from(board), maxLevelUsed, firstHint };
              break;
            }
          }
          if (foundHS) break;
        }
        if (progress) continue;
      }

      if (tierLimit < 2) break;

      // 3. Tier 2: Pointing Pairs/Triples (宫区块对行列排除) & Box-Line Reduction
      let eliminated = false;
      for (let b = 0; b < size; b++) {
        const boxCells = boxes[b];
        for (let d = 1; d <= size; d++) {
          const bit = 1 << (d - 1);
          let rSame = -1, cSame = -1;
          let rOk = true, cOk = true, count = 0;
          for (const idx of boxCells) {
            if (board[idx] === 0 && (cands[idx] & bit)) {
              count++;
              const r = rowOf[idx], c = colOf[idx];
              if (rSame === -1) rSame = r; else if (rSame !== r) rOk = false;
              if (cSame === -1) cSame = c; else if (cSame !== c) cOk = false;
            }
          }
          if (count >= 2) {
            if (rOk) {
              for (const idx of rows[rSame]) {
                if (boxOf[idx] !== b && (cands[idx] & bit)) {
                  cands[idx] &= ~bit;
                  eliminated = true;
                }
              }
            }
            if (cOk) {
              for (const idx of cols[cSame]) {
                if (boxOf[idx] !== b && (cands[idx] & bit)) {
                  cands[idx] &= ~bit;
                  eliminated = true;
                }
              }
            }
          }
        }
      }
      if (eliminated) {
        if (2 > maxLevelUsed) maxLevelUsed = 2;
        progress = true;
        continue;
      }

      // Box-Line Reduction (行/列区块对宫排除)
      for (const lineUnits of [rows, cols]) {
        for (let l = 0; l < size; l++) {
          const lineCells = lineUnits[l];
          for (let d = 1; d <= size; d++) {
            const bit = 1 << (d - 1);
            let bSame = -1, bOk = true, count = 0;
            for (const idx of lineCells) {
              if (board[idx] === 0 && (cands[idx] & bit)) {
                count++;
                const b = boxOf[idx];
                if (bSame === -1) bSame = b; else if (bSame !== b) bOk = false;
              }
            }
            if (count >= 2 && bOk) {
              for (const idx of boxes[bSame]) {
                if (!lineCells.includes(idx) && (cands[idx] & bit)) {
                  cands[idx] &= ~bit;
                  eliminated = true;
                }
              }
            }
          }
        }
      }
      if (eliminated) {
        if (2 > maxLevelUsed) maxLevelUsed = 2;
        progress = true;
        continue;
      }

      // 4. Tier 2: Naked Pairs (显性数对)
      for (const u of units) {
        const pairCells = u.cells.filter(idx => board[idx] === 0 && popcount(cands[idx]) === 2);
        for (let i = 0; i < pairCells.length; i++) {
          for (let j = i + 1; j < pairCells.length; j++) {
            const c1 = pairCells[i], c2 = pairCells[j];
            if (cands[c1] === cands[c2]) {
              const mask = cands[c1];
              for (const idx of u.cells) {
                if (idx !== c1 && idx !== c2 && board[idx] === 0 && (cands[idx] & mask)) {
                  cands[idx] &= ~mask;
                  eliminated = true;
                }
              }
            }
          }
        }
      }
      if (eliminated) {
        if (2 > maxLevelUsed) maxLevelUsed = 2;
        progress = true;
        continue;
      }

      if (tierLimit < 3) break;

      // 5. Tier 3: Naked Triples (显性三数组)
      for (const u of units) {
        const candCells = u.cells.filter(idx => {
          const pc = popcount(cands[idx]);
          return board[idx] === 0 && pc >= 2 && pc <= 3;
        });
        const len = candCells.length;
        for (let i = 0; i < len; i++) {
          for (let j = i + 1; j < len; j++) {
            for (let k = j + 1; k < len; k++) {
              const union = cands[candCells[i]] | cands[candCells[j]] | cands[candCells[k]];
              if (popcount(union) === 3) {
                for (const idx of u.cells) {
                  if (idx !== candCells[i] && idx !== candCells[j] && idx !== candCells[k] && board[idx] === 0 && (cands[idx] & union)) {
                    cands[idx] &= ~union;
                    eliminated = true;
                  }
                }
              }
            }
          }
        }
      }
      if (eliminated) {
        if (3 > maxLevelUsed) maxLevelUsed = 3;
        progress = true;
        continue;
      }

      // 6. Tier 3: Hidden Pairs (隐性数对)
      for (const u of units) {
        const digitPos = Array.from({ length: size + 1 }, () => []);
        for (const idx of u.cells) {
          if (board[idx] !== 0) continue;
          for (let d = 1; d <= size; d++) {
            if (cands[idx] & (1 << (d - 1))) digitPos[d].push(idx);
          }
        }
        for (let d1 = 1; d1 <= size; d1++) {
          if (digitPos[d1].length !== 2) continue;
          for (let d2 = d1 + 1; d2 <= size; d2++) {
            if (digitPos[d2].length === 2 && digitPos[d1][0] === digitPos[d2][0] && digitPos[d1][1] === digitPos[d2][1]) {
              const keepMask = (1 << (d1 - 1)) | (1 << (d2 - 1));
              for (const idx of digitPos[d1]) {
                if ((cands[idx] & ~keepMask) !== 0) {
                  cands[idx] &= keepMask;
                  eliminated = true;
                }
              }
            }
          }
        }
      }
      if (eliminated) {
        if (3 > maxLevelUsed) maxLevelUsed = 3;
        progress = true;
        continue;
      }

      // 7. Tier 3: X-Wing (行与列)
      if (size === 9) {
        for (let d = 1; d <= size; d++) {
          const bit = 1 << (d - 1);
          // 按行找恰好2个候选列的行
          const rowPairs = [];
          for (let r = 0; r < size; r++) {
            const cs = [];
            for (let c = 0; c < size; c++) {
              const idx = r * size + c;
              if (board[idx] === 0 && (cands[idx] & bit)) cs.push(c);
            }
            if (cs.length === 2) rowPairs.push({ r, c1: cs[0], c2: cs[1] });
          }
          for (let i = 0; i < rowPairs.length; i++) {
            for (let j = i + 1; j < rowPairs.length; j++) {
              if (rowPairs[i].c1 === rowPairs[j].c1 && rowPairs[i].c2 === rowPairs[j].c2) {
                const r1 = rowPairs[i].r, r2 = rowPairs[j].r;
                for (const c of [rowPairs[i].c1, rowPairs[i].c2]) {
                  for (let r = 0; r < size; r++) {
                    if (r !== r1 && r !== r2) {
                      const idx = r * size + c;
                      if (board[idx] === 0 && (cands[idx] & bit)) {
                        cands[idx] &= ~bit;
                        eliminated = true;
                      }
                    }
                  }
                }
              }
            }
          }

          // 按列找恰好2个候选行的列
          const colPairs = [];
          for (let c = 0; c < size; c++) {
            const rs = [];
            for (let r = 0; r < size; r++) {
              const idx = r * size + c;
              if (board[idx] === 0 && (cands[idx] & bit)) rs.push(r);
            }
            if (rs.length === 2) colPairs.push({ c, r1: rs[0], r2: rs[1] });
          }
          for (let i = 0; i < colPairs.length; i++) {
            for (let j = i + 1; j < colPairs.length; j++) {
              if (colPairs[i].r1 === colPairs[j].r1 && colPairs[i].r2 === colPairs[j].r2) {
                const c1 = colPairs[i].c, c2 = colPairs[j].c;
                for (const r of [colPairs[i].r1, colPairs[i].r2]) {
                  for (let c = 0; c < size; c++) {
                    if (c !== c1 && c !== c2) {
                      const idx = r * size + c;
                      if (board[idx] === 0 && (cands[idx] & bit)) {
                        cands[idx] &= ~bit;
                        eliminated = true;
                      }
                    }
                  }
                }
              }
            }
          }
        }
        if (eliminated) {
          if (3 > maxLevelUsed) maxLevelUsed = 3;
          progress = true;
          continue;
        }

        // 8. Tier 3: XY-Wing
        const biCells = [];
        for (let i = 0; i < total; i++) {
          if (board[i] === 0 && popcount(cands[i]) === 2) biCells.push(i);
        }
        for (const pivot of biCells) {
          const pMask = cands[pivot];
          const [x, y] = maskToDigits(pMask, size);
          const bitX = 1 << (x - 1), bitY = 1 << (y - 1);
          const wingPeers = biCells.filter(c => c !== pivot && peers[pivot].includes(c));
          for (let i = 0; i < wingPeers.length; i++) {
            const w1 = wingPeers[i];
            const m1 = cands[w1];
            if ((m1 & bitX) && !(m1 & bitY)) {
              const zBit = m1 & ~bitX;
              for (let j = 0; j < wingPeers.length; j++) {
                if (i === j) continue;
                const w2 = wingPeers[j];
                if (cands[w2] === (bitY | zBit)) {
                  // 消除同时能看到 w1 和 w2 的格子中的 z
                  for (const target of peers[w1]) {
                    if (target !== pivot && board[target] === 0 && peers[w2].includes(target) && (cands[target] & zBit)) {
                      cands[target] &= ~zBit;
                      eliminated = true;
                    }
                  }
                }
              }
            }
          }
        }
        if (eliminated) {
          if (3 > maxLevelUsed) maxLevelUsed = 3;
          progress = true;
          continue;
        }
      }
    }

    return { solved: false, grid: Array.from(board), maxLevelUsed, firstHint };
  }

  /**
   * 挖洞生成指定难度的数独
   * symmetry: 'central' | 'horizontal' | 'none'
   */
  function generatePuzzle(size = 9, difficulty = 'medium', symmetry = 'central') {
    const topo = getTopology(size);
    const { total } = topo;

    const clueRanges = size === 4
      ? { easy: [9, 11], medium: [6, 8], hard: [4, 5], extreme: [4, 4] }
      : { easy: [36, 44], medium: [24, 33], hard: [22, 28], extreme: [17, 25] };

    const maxAttempts = size === 4 ? 50 : (difficulty === 'extreme' ? 30 : (difficulty === 'hard' ? 20 : 12));
    let bestFallback = null;

    function tryDig(puzzle, group, clues) {
      if (clues - group.length < (size === 4 ? 4 : 17)) return false;
      const saved = group.map(i => puzzle[i]);
      for (const i of group) puzzle[i] = 0;

      if (countSolutions(puzzle, size, 2) !== 1) {
        group.forEach((i, k) => { puzzle[i] = saved[k]; });
        return false;
      }

      if (difficulty !== 'extreme') {
        const logicRes = solveByLogic(puzzle, size, difficulty);
        if (!logicRes.solved) {
          group.forEach((i, k) => { puzzle[i] = saved[k]; });
          return false;
        }
      }
      return true;
    }

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const solution = generateFullBoard(size);
      const puzzle = solution.slice();
      let clues = total;

      // 构造挖洞顺序
      const indices = [];
      const visited = new Uint8Array(total);
      const allPos = shuffle(Array.from({ length: total }, (_, i) => i));

      for (const idx of allPos) {
        if (visited[idx]) continue;
        let partner = -1;
        if (symmetry === 'central') {
          partner = total - 1 - idx;
        } else if (symmetry === 'horizontal') {
          const r = topo.rowOf[idx], c = topo.colOf[idx];
          partner = r * size + (size - 1 - c);
        }
        visited[idx] = 1;
        if (partner !== -1 && partner !== idx && !visited[partner]) {
          visited[partner] = 1;
          indices.push([idx, partner]);
        } else {
          indices.push([idx]);
        }
      }

      const [minClues, maxClues] = clueRanges[difficulty];
      const targetClues = minClues + Math.floor(Math.random() * (maxClues - minClues + 1));

      for (const group of indices) {
        if (difficulty === 'easy' && clues <= targetClues) break;
        if (difficulty === 'medium' && clues <= minClues) break;
        if (tryDig(puzzle, group, clues)) {
          clues -= group.length;
          if (difficulty === 'medium' && clues <= targetClues && !solveByLogic(puzzle, size, 'easy').solved) {
            break;
          }
        }
      }

      // 对于 hard / extreme，如果对称挖洞后仍未达到目标难度，进行单格精挖
      if ((difficulty === 'hard' || difficulty === 'extreme') && symmetry !== 'none') {
        const curHard = solveByLogic(puzzle, size, 'hard').solved;
        const curMed = solveByLogic(puzzle, size, 'medium').solved;
        const needMore = (difficulty === 'extreme' && curHard) || (difficulty === 'hard' && curMed);
        if (needMore) {
          const remPos = shuffle(Array.from({ length: total }, (_, i) => i).filter(i => puzzle[i] !== 0));
          for (const idx of remPos) {
            if (tryDig(puzzle, [idx], clues)) {
              clues--;
            }
          }
        }
      }

      // 评估最终生成的题目难度
      const easyCheck = solveByLogic(puzzle, size, 'easy').solved;
      const medCheck = solveByLogic(puzzle, size, 'medium').solved;
      const hardCheck = solveByLogic(puzzle, size, 'hard').solved;

      let actualTier = 'extreme';
      if (easyCheck) actualTier = 'easy';
      else if (medCheck) actualTier = 'medium';
      else if (hardCheck) actualTier = 'hard';

      const candidate = {
        size,
        difficulty: actualTier,
        requestedDifficulty: difficulty,
        puzzle,
        solution,
        clues
      };

      if (actualTier === difficulty) {
        return candidate;
      }

      // 记录最接近的备选
      if (!bestFallback) {
        bestFallback = candidate;
      } else if (difficulty === 'extreme' && !hardCheck) {
        bestFallback = candidate;
      } else if (difficulty === 'hard' && hardCheck && !easyCheck) {
        bestFallback = candidate;
      } else if (difficulty === 'medium' && medCheck && !easyCheck) {
        bestFallback = candidate;
      }
    }

    return bestFallback;
  }

  /**
   * 获取智能提示
   */
  function getSmartHint(currentGrid, solution, size) {
    // 1. 先检查是否有填错的格子
    for (let i = 0; i < currentGrid.length; i++) {
      if (currentGrid[i] !== 0 && currentGrid[i] !== solution[i]) {
        const r = Math.floor(i / size) + 1;
        const c = (i % size) + 1;
        return {
          type: 'fix',
          idx: i,
          digit: solution[i],
          message: `第${r}行第${c}列填写有误，已修正为 ${solution[i]}`
        };
      }
    }

    // 2. 尝试人类逻辑找一步
    const logic = solveByLogic(currentGrid, size, 'hard', true);
    if (logic.firstHint) {
      return {
        type: 'logic',
        idx: logic.firstHint.idx,
        digit: logic.firstHint.digit,
        message: logic.firstHint.reason
      };
    }

    // 3. 纯逻辑卡住（极难猜测题），直接给出一个关键格子的答案
    const empties = [];
    for (let i = 0; i < currentGrid.length; i++) {
      if (currentGrid[i] === 0) empties.push(i);
    }
    if (empties.length > 0) {
      const idx = empties[Math.floor(Math.random() * empties.length)];
      const r = Math.floor(idx / size) + 1;
      const c = (idx % size) + 1;
      return {
        type: 'guess',
        idx,
        digit: solution[idx],
        message: `此处需高阶试错/猜测：已为您揭晓第${r}行第${c}列的数字 ${solution[idx]}`
      };
    }

    return null;
  }

  /**
   * 验证当前盘面是否有规则冲突（行、列、宫重复）
   */
  function findConflicts(grid, size) {
    const topo = getTopology(size);
    const conflicts = new Set();
    for (let i = 0; i < topo.total; i++) {
      const v = grid[i];
      if (v === 0) continue;
      for (const p of topo.peers[i]) {
        if (grid[p] === v) {
          conflicts.add(i);
          conflicts.add(p);
        }
      }
    }
    return conflicts;
  }

  global.SudokuEngine = {
    DIFFICULTY_META,
    getTopology,
    solveExact,
    countSolutions,
    solveByLogic,
    generatePuzzle,
    getSmartHint,
    findConflicts
  };
})(window);
