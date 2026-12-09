import { Chess } from 'chess.js';
import engineUrl from 'stockfish/src/stockfish-17.1-lite-single-03e3232.js?url';
import wasmUrl from 'stockfish/src/stockfish-17.1-lite-single-03e3232.wasm?url';
import stockfishLicenseUrl from 'stockfish/Copying.txt?url';

// The single-threaded build works on GitHub Pages without cross-origin isolation.
export { stockfishLicenseUrl };
export const stockfishSourceUrl = 'https://github.com/nmrugg/stockfish.js/tree/v17.1.0';

/** Parse a PGN into verbose moves and the FEN before and after each move. */
export function parseGame(pgn) {
  const chess = new Chess();
  chess.loadPgn(pgn);
  const moves = chess.history({ verbose: true });
  if (!moves.length) throw new Error('The PGN does not contain any moves.');
  return {
    headers: chess.getHeaders(),
    moves,
    positions: [moves[0].before, ...moves.map((move) => move.after)],
  };
}

function abortError() {
  return new DOMException('Review cancelled', 'AbortError');
}

function uciMove(move) {
  return move.from + move.to + (move.promotion || '');
}

// Mate scores are mapped beyond any ordinary centipawn evaluation, retaining
// their distance so that losing a forced mate is reflected in the loss.
function scoreFromInfo(line, turn) {
  const match = line.match(/\bscore (cp|mate) (-?\d+)/);
  if (!match || /\b(?:lowerbound|upperbound)\b/.test(line)) return null;
  const value = Number(match[2]) * (turn === 'w' ? 1 : -1);
  if (match[1] === 'cp') return { cp: value, mate: null };
  return { cp: Math.sign(value) * (100000 - Math.min(Math.abs(value), 999) * 100), mate: value };
}

function terminalScore(chess) {
  if (chess.isCheckmate()) {
    const sign = chess.turn() === 'w' ? -1 : 1;
    return { cp: sign * 100000, mate: 0 };
  }
  return chess.isStalemate() || chess.isInsufficientMaterial() ? { cp: 0, mate: null } : null;
}

function classify(loss, playedBest) {
  if (playedBest) return 'best';
  if (loss < 20) return 'excellent';
  if (loss < 50) return 'good';
  if (loss < 100) return 'inaccuracy';
  if (loss < 200) return 'mistake';
  return 'blunder';
}

/**
 * Analyze every move with a local Stockfish worker. Scores are White-relative;
 * loss is in centipawns from the moving player's perspective. The progress
 * callback receives { completed, total, analysis } after each move. Aborting
 * the supplied AbortSignal terminates the worker and rejects with AbortError.
 */
export async function analyzeGame(game, { onProgress, signal, depth = 12 } = {}) {
  if (signal?.aborted) throw abortError();
  // The worker accepts an encoded absolute WASM URL in its fragment; Vite
  // emits both assets with base-relative URLs in production.
  const worker = new Worker(`${engineUrl}#${encodeURIComponent(new URL(wasmUrl, document.baseURI).href)}`);
  let pending = null;
  let failure = null;
  const fail = (error) => {
    failure = error;
    if (pending) {
      const { reject } = pending;
      pending = null;
      reject(error);
    }
  };
  const abort = () => {
    worker.terminate();
    fail(abortError());
  };
  signal?.addEventListener('abort', abort, { once: true });
  worker.onerror = (event) => fail(new Error(`Stockfish failed: ${event.message || 'worker error'}`));
  worker.onmessageerror = () => fail(new Error('Stockfish sent an unreadable message.'));
  worker.onmessage = (event) => {
    for (const line of String(event.data).split('\n')) {
      if (!pending) break;
      pending.receive(line.trim());
    }
  };

  const command = (text, receive) => new Promise((resolve, reject) => {
    if (failure) return reject(failure);
    pending = { reject, receive: (line) => receive(line, (result) => {
      pending = null;
      resolve(result);
    }) };
    worker.postMessage(text);
  });
  const waitFor = (text, expected) => command(text, (line, done) => {
    if (line === expected) done();
  });

  try {
    await waitFor('uci', 'uciok');
    await waitFor('isready', 'readyok');
    const chess = new Chess(game.positions[0]);
    const played = [];
    const initialFen = game.positions[0];
    const evaluate = async () => {
      const terminal = terminalScore(chess);
      if (terminal) return { score: terminal, bestMove: null };
      const turn = chess.turn();
      worker.postMessage(`position fen ${initialFen}${played.length ? ` moves ${played.join(' ')}` : ''}`);
      let score = null;
      return command(`go depth ${depth}`, (line, done) => {
        if (line.startsWith('info ')) score = scoreFromInfo(line, turn) || score;
        if (line.startsWith('bestmove ')) {
          const bestMove = line.split(/\s+/)[1];
          if (!score) {
            fail(new Error('Stockfish returned no evaluation for the position.'));
            return;
          }
          done({ score, bestMove: bestMove === '(none)' ? null : bestMove });
        }
      });
    };
    let before = await evaluate();
    const results = [];
    for (const move of game.moves) {
      if (failure) throw failure;
      const playedMove = uciMove(move);
      chess.move({ from: move.from, to: move.to, promotion: move.promotion });
      played.push(playedMove);
      const after = await evaluate();
      const loss = Math.max(0, Math.round((before.score.cp - after.score.cp) * (move.color === 'w' ? 1 : -1)));
      const analysis = {
        classification: classify(loss, playedMove === before.bestMove),
        loss,
        before: before.score,
        after: after.score,
        bestMove: before.bestMove,
      };
      results.push(analysis);
      onProgress?.({ completed: results.length, total: game.moves.length, analysis });
      before = after;
    }
    if (failure) throw failure;
    return results;
  } finally {
    signal?.removeEventListener('abort', abort);
    worker.terminate();
  }
}
