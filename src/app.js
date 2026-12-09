import { Chess } from 'chess.js';
import { parseGame, analyzeGame, stockfishLicenseUrl, stockfishSourceUrl } from './review.js';
import './style.css';

const sample = `[Event "A friendly game"]
[Site "London"]
[Date "1851.06.21"]
[White "Adolf Anderssen"]
[Black "Lionel Kieseritzky"]
[Result "1-0"]

1. e4 e5 2. f4 exf4 3. Bc4 Qh4+ 4. Kf1 b5 5. Bxb5 Nf6
6. Nf3 Qh6 7. d3 Nh5 8. Nh4 Qg5 9. Nf5 c6 10. g4 Nf6
11. Rg1 cxb5 12. h4 Qg6 13. h5 Qg5 14. Qf3 Ng8 15. Bxf4 Qf6
16. Nc3 Bc5 17. Nd5 Qxb2 18. Bd6 Bxg1 19. e5 Qxa1+
20. Ke2 Na6 21. Nxg7+ Kd8 22. Qf6+ Nxf6 23. Be7# 1-0`;

const app = document.querySelector('#app');
const labels = { best: ['Best', '#a8cf7c', '★'], excellent: ['Excellent', '#a8cf7c', '!'], good: ['Good', '#94bb72', '✓'], inaccuracy: ['Inaccuracy', '#ebc15e', '?!'], mistake: ['Mistake', '#e69b55', '?'], blunder: ['Blunder', '#dc6b60', '??'] };
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
let game = parseGame(sample);
let index = 0;
let flipped = false;
let analysis = [];
let status = 'idle';
let error = '';
let controller = null;
let dialogOpen = false;
let dialogError = '';
let pgnInput = '';
let soundEnabled = true;
let speechEnabled = false;
let audioContext;
let impactNoise;

function announcePosition() {
  if (soundEnabled && (window.AudioContext || window.webkitAudioContext)) {
    audioContext ||= new (window.AudioContext || window.webkitAudioContext)();
    if (audioContext.state === 'suspended') audioContext.resume();
    if (!impactNoise) {
      impactNoise = audioContext.createBuffer(1, Math.ceil(audioContext.sampleRate * 0.07), audioContext.sampleRate);
      const samples = impactNoise.getChannelData(0);
      for (let i = 0; i < samples.length; i++) samples[i] = Math.random() * 2 - 1;
    }
    const now = audioContext.currentTime;
    const noise = audioContext.createBufferSource();
    const filter = audioContext.createBiquadFilter();
    const noiseGain = audioContext.createGain();
    noise.buffer = impactNoise;
    filter.type = 'lowpass';
    filter.frequency.value = 1900;
    noiseGain.gain.setValueAtTime(0.32, now);
    noiseGain.gain.exponentialRampToValueAtTime(0.001, now + 0.065);
    noise.connect(filter).connect(noiseGain).connect(audioContext.destination);
    noise.start(now);
    const resonance = audioContext.createOscillator();
    const resonanceGain = audioContext.createGain();
    resonance.type = 'sine';
    resonance.frequency.setValueAtTime(180, now);
    resonance.frequency.exponentialRampToValueAtTime(100, now + 0.055);
    resonanceGain.gain.setValueAtTime(0.2, now);
    resonanceGain.gain.exponentialRampToValueAtTime(0.001, now + 0.075);
    resonance.connect(resonanceGain).connect(audioContext.destination);
    resonance.start(now);
    resonance.stop(now + 0.075);
  }
  if (speechEnabled && 'speechSynthesis' in window) {
    window.speechSynthesis.cancel();
    const move = game.moves[index - 1];
    const entry = analysis[index - 1];
    const text = move
      ? `${move.color === 'w' ? 'White' : 'Black'} played ${move.san}. ${entry ? `${labels[entry.classification][0]}. ${moveDescription(entry)}` : ''}`
      : 'Starting position.';
    window.speechSynthesis.speak(new SpeechSynthesisUtterance(text));
  }
}

function scoreText(score) {
  if (!score) return '0.0';
  if (score.mate != null) return `${score.cp < 0 ? '−' : '+'}M${Math.abs(score.mate)}`;
  const n = score.cp / 100;
  return `${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(n).toFixed(1)}`;
}
function moveDescription(entry) {
  if (!entry) return 'Run the review to see feedback on this move.';
  const loss = entry.loss / 100;
  return entry.loss < 5 ? 'This move keeps the position on track.' : `This move gives up about ${loss.toFixed(1)} pawns of advantage.${entry.bestMove ? ` Engine suggestion: ${entry.bestMove}.` : ''}`;
}
function boardMarkup() {
  const board = new Chess(game.positions[index]);
  const files = flipped ? 'hgfedcba' : 'abcdefgh';
  const ranks = flipped ? '12345678' : '87654321';
  const last = game.moves[index - 1];
  return [...ranks].map((rank, row) => `<div role="row" style="display:contents">${[...files].map((file, col) => {
    const square = file + rank;
    const piece = board.get(square);
    const light = (file.charCodeAt(0) - 97 + Number(rank)) % 2 === 0;
    const name = piece ? `${piece.color === 'w' ? 'White' : 'Black'} ${ { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' }[piece.type]}` : 'Empty';
    return `<div class="square ${light ? 'light-square' : 'dark-square'} ${last && (last.from === square || last.to === square) ? 'last' : ''}" role="gridcell" aria-label="${square}, ${name}">${col === 0 ? `<span class="coordinate rank" aria-hidden="true">${rank}</span>` : ''}${row === 7 ? `<span class="coordinate file" aria-hidden="true">${file}</span>` : ''}${piece ? `<img class="piece" src="${import.meta.env.BASE_URL}pieces/${piece.color}${piece.type.toUpperCase()}.svg" alt="" draggable="false">` : ''}</div>`;
  }).join('')}</div>`).join('');
}
function moveMarkup() {
  if (!game.moves.length) return '<div class="empty-moves">No moves in this game yet.</div>';
  let rows = '';
  const [, turn, , , , fullmove] = game.positions[0].split(' ');
  const offset = turn === 'b' ? 1 : 0;
  const count = Math.ceil((game.moves.length + offset) / 2);
  for (let row = 0; row < count; row++) {
    const cells = [row * 2 - offset, row * 2 + 1 - offset].map(n => {
      const move = game.moves[n];
      if (!move) return '<span></span>';
      const label = analysis[n] && labels[analysis[n].classification];
      return `<button class="move ${index === n + 1 ? 'active' : ''}" data-action="move" data-index="${n + 1}" ${index === n + 1 ? 'aria-current="step"' : ''} aria-label="Move ${Number(fullmove) + row}, ${move.color === 'w' ? 'White' : 'Black'}, ${escape(move.san)}${label ? `, ${label[0]}` : ''}">${escape(move.san)}${label ? `<span class="move-mark" style="color:${label[1]}">${label[2]}</span>` : ''}</button>`;
    }).join('');
    rows += `<div class="move-row"><span class="move-number">${Number(fullmove) + row}.</span>${cells}</div>`;
  }
  return rows;
}
function render(revealMove = false) {
  const active = document.activeElement;
  const focused = active?.dataset?.action;
  const focusedMove = active?.dataset?.index;
  const editingPgn = active?.id === 'pgn';
  const selection = editingPgn ? [active.selectionStart, active.selectionEnd] : null;
  const moveScroll = app.querySelector('.moves')?.scrollTop || 0;
  const score = analysis[index - 1]?.after || (index === 0 ? analysis[0]?.before : null);
  const blackPercent = score ? 100 - Math.max(5, Math.min(95, 50 + 45 * Math.tanh(score.cp / 400))) : 50;
  const current = analysis[index - 1];
  const currentLabel = current && labels[current.classification];
  const player = color => {
    const key = color === 'white' ? 'White' : 'Black';
    const name = game.headers[key] && game.headers[key] !== '?' ? game.headers[key] : key;
    const rating = game.headers[`${key}Elo`];
    return `<div class="player"><div class="avatar ${color === 'white' ? 'light' : ''}" aria-hidden="true">${color === 'white' ? '♙' : '♟'}</div><div><div class="player-name">${escape(name)}</div><div class="player-meta">${key}${rating && rating !== '?' ? ` · ${escape(rating)}` : ''}</div></div><span class="player-side">${color === 'white' ? 'White' : 'Black'}</span></div>`;
  };
  const summaryTitle = status === 'running' ? 'Analyzing your game' : status === 'done' ? 'Your review is ready' : status === 'error' ? 'Review unavailable' : 'Ready when you are';
  const summaryCopy = status === 'running' ? `Reviewed ${analysis.length} of ${game.moves.length} moves` : status === 'done' ? `${game.moves.length} moves analyzed on your device` : status === 'error' ? escape(error) : 'Find the moments that shaped the game.';
  const reviewText = status === 'running' ? 'Stop analysis' : status === 'done' ? 'Analyze again' : 'Start game review';
  app.innerHTML = `<div class="app-shell"><header class="topbar"><div class="brand"><span class="brand-mark" aria-hidden="true">♞</span> opening review</div><div class="top-actions"><span class="top-label">Your games, your device</span><button class="button button-secondary top-button" data-action="import">＋ &nbsp;Import PGN</button></div></header><main class="page"><div class="heading"><div><p class="eyebrow">Your game, a little clearer</p><h1>Game Review</h1><p>Every move has a story. Let's find yours.</p></div><span class="heading-note">A little better, one move at a time.</span></div><div class="workspace"><section class="board-area" aria-label="Chess board and navigation">${player(flipped ? 'white' : 'black')}<div class="board-row"><div class="eval-bar" role="meter" aria-label="Position evaluation" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(100 - blackPercent)}" aria-valuetext="${score ? `White evaluation ${scoreText(score)}` : 'Evaluation unavailable'}"><div class="eval-black" style="height:${blackPercent}%"></div><span class="eval-value">${score ? escape(scoreText(score)) : '—'}</span></div><div class="board" role="grid" aria-label="Position after ${index} moves">${boardMarkup()}</div></div>${player(flipped ? 'black' : 'white')}<div class="board-controls"><span class="board-hint">Use ← → to navigate moves</span><div class="nav-controls"><button class="icon-button flip" data-action="flip" aria-label="Flip board" title="Flip board">⇅</button><button class="icon-button" data-action="first" aria-label="Go to first position" title="First position" ${index === 0 ? 'disabled' : ''}>⏮</button><button class="icon-button" data-action="previous" aria-label="Previous move" title="Previous move" ${index === 0 ? 'disabled' : ''}>‹</button><button class="icon-button" data-action="next" aria-label="Next move" title="Next move" ${index === game.moves.length ? 'disabled' : ''}>›</button><button class="icon-button" data-action="last" aria-label="Go to last position" title="Last position" ${index === game.moves.length ? 'disabled' : ''}>⏭</button></div></div></section><aside class="sidebar" aria-label="Game review"><div class="sidebar-head"><div class="sidebar-kicker"><span class="section-label">Post-game analysis</span><span class="badge">${status === 'done' ? 'Review complete' : 'Game review'}</span></div><h2>See the bigger picture.</h2><p class="subtle">Explore your moves and learn from every game.</p></div><div class="review-body"><div class="summary-card" role="status"><div class="summary-icon" aria-hidden="true">✦</div><div><div class="summary-title">${summaryTitle}</div><div class="summary-copy">${summaryCopy}</div>${status === 'running' ? `<div class="progress"><span style="width:${100 * analysis.length / game.moves.length}%"></span></div>` : ''}</div></div><button class="button button-primary review-button" data-action="review" ${!game.moves.length ? 'disabled' : ''}>${reviewText} &nbsp; ${status === 'running' ? '■' : '→'}</button><div class="moves-heading"><h3>Moves</h3><span>${game.moves.length} half-moves</span></div><div class="moves" aria-label="Move list">${moveMarkup()}</div><div class="detail"><h3 class="detail-heading">Move insights</h3>${index === 0 ? '<p class="detail-title">The starting position</p><p class="detail-text">Choose a move to explore the game.</p>' : `<p class="detail-title">${escape(game.moves[index - 1].san)} ${currentLabel ? `<span style="color:${currentLabel[1]}">· ${currentLabel[0]}</span>` : ''}</p><p class="detail-text">${escape(moveDescription(current))}</p>`}</div><div class="legend"><span class="legend-item"><i class="dot" style="background:#a8cf7c"></i>Strong</span><span class="legend-item"><i class="dot" style="background:#ebc15e"></i>Inaccuracy</span><span class="legend-item"><i class="dot" style="background:#e69b55"></i>Mistake</span><span class="legend-item"><i class="dot" style="background:#dc6b60"></i>Blunder</span></div><p class="footer-note">Analysis runs locally in your browser.<br>Powered by Stockfish · <a href="${escape(stockfishLicenseUrl)}" target="_blank" rel="noopener">GPL-3.0</a> · <a href="${escape(stockfishSourceUrl)}" target="_blank" rel="noopener">Source</a></p></div></aside></div></main></div>${dialogOpen ? `<div class="dialog-backdrop"><section class="dialog" role="dialog" aria-modal="true" aria-labelledby="dialog-title"><div class="dialog-top"><div><h2 id="dialog-title">Import a game</h2><p class="subtle">Paste a PGN to bring your game into review.</p></div><button class="close" data-action="close" aria-label="Close import dialog">×</button></div><label for="pgn">PGN notation</label><textarea id="pgn" placeholder="Paste your PGN here…" spellcheck="false">${escape(pgnInput)}</textarea>${dialogError ? `<p class="error" role="alert">${escape(dialogError)}</p>` : ''}<div class="dialog-actions"><button class="button button-secondary" data-action="sample">Use sample game</button><div><button class="button button-secondary" data-action="close">Cancel</button><button class="button button-primary" data-action="load">Load game</button></div></div></section></div>` : ''}`;
  app.querySelector('.sidebar-head').insertAdjacentHTML('beforeend', `<div class="audio-controls" aria-label="Audio settings"><button type="button" data-action="sound" aria-pressed="${soundEnabled}">Sound ${soundEnabled ? 'on' : 'off'}</button><button type="button" data-action="speech" aria-pressed="${speechEnabled}" ${'speechSynthesis' in window ? '' : 'disabled title="Speech is not supported in this browser"'}>Voice ${speechEnabled ? 'on' : 'off'}</button></div>`);
  app.querySelector('.moves').scrollTop = moveScroll;
  if (revealMove) app.querySelector('.move.active')?.scrollIntoView({ block: 'nearest' });
  let restore = editingPgn ? app.querySelector('#pgn') : focused === 'move' ? app.querySelector(`[data-action="move"][data-index="${focusedMove}"]`) : focused ? app.querySelector(`[data-action="${focused}"]`) : null;
  if (restore?.disabled) restore = app.querySelector(`[data-action="${index === 0 ? 'next' : 'previous'}"]`);
  if (restore && !restore.disabled) {
    restore.focus({ preventScroll: true });
    if (selection) restore.setSelectionRange(...selection);
  }
}
function loadGame(pgn) {
  if ('speechSynthesis' in window) window.speechSynthesis.cancel();
  try {
    const next = parseGame(pgn);
    if (!next.moves.length) throw new Error('This PGN does not contain any moves.');
    controller?.abort();
    controller = null;
    game = next;
    index = 0;
    analysis = [];
    status = 'idle';
    error = '';
    dialogOpen = false;
    dialogError = '';
    render();
  } catch (err) {
    dialogError = `Could not load that game. ${err.message || 'Please check your PGN and try again.'}`;
    render();
    app.querySelector('#pgn')?.focus();
  }
}
async function review() {
  if (status === 'running') {
    controller.abort();
    controller = null;
    status = 'idle';
    analysis = [];
    render();
    return;
  }
  const run = new AbortController();
  controller = run;
  analysis = [];
  status = 'running';
  error = '';
  render();
  try {
    const result = await analyzeGame(game, { signal: run.signal, onProgress: ({ analysis: entry }) => {
      if (controller !== run) return;
      analysis.push(entry);
      render();
    } });
    if (controller !== run) return;
    analysis = result;
    status = 'done';
  } catch (err) {
    if (controller !== run) return;
    status = 'error';
    error = err.message || 'The engine could not start. Please try again.';
  }
  controller = null;
  render();
}
app.addEventListener('input', event => { if (event.target.id === 'pgn') pgnInput = event.target.value; });
app.addEventListener('click', event => {
  const button = event.target.closest('[data-action]');
  if (!button) return;
  const previousIndex = index;
  switch (button.dataset.action) {
    case 'import': dialogOpen = true; dialogError = ''; pgnInput = ''; render(); app.querySelector('#pgn').focus(); return;
    case 'close': dialogOpen = false; dialogError = ''; render(); app.querySelector('[data-action="import"]').focus(); return;
    case 'sample': loadGame(sample); return;
    case 'load': loadGame(pgnInput); return;
    case 'review': review(); return;
    case 'sound': soundEnabled = !soundEnabled; render(); return;
    case 'speech': speechEnabled = !speechEnabled; if (!speechEnabled) window.speechSynthesis.cancel(); render(); return;
    case 'flip': flipped = !flipped; break;
    case 'first': index = 0; break;
    case 'previous': index = Math.max(0, index - 1); break;
    case 'next': index = Math.min(game.moves.length, index + 1); break;
    case 'last': index = game.moves.length; break;
    case 'move': index = Number(button.dataset.index); break;
  }
  if (index !== previousIndex) announcePosition();
  render(['first', 'previous', 'next', 'last', 'move'].includes(button.dataset.action));
});
document.addEventListener('keydown', event => {
  if (dialogOpen) {
    if (event.key === 'Escape') { dialogOpen = false; render(); app.querySelector('[data-action="import"]').focus(); }
    if (event.key === 'Tab') {
      const controls = [...app.querySelectorAll('.dialog button, .dialog textarea')];
      const first = controls[0], last = controls[controls.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    }
    return;
  }
  if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
    const previousIndex = index;
    event.preventDefault();
    index = Math.max(0, Math.min(game.moves.length, index + (event.key === 'ArrowRight' ? 1 : -1)));
    if (index !== previousIndex) announcePosition();
    render(true);
  }
});
render();
