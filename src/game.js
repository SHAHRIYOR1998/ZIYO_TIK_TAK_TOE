const WIN_LINES = [
  [0, 1, 2],
  [3, 4, 5],
  [6, 7, 8],
  [0, 3, 6],
  [1, 4, 7],
  [2, 5, 8],
  [0, 4, 8],
  [2, 4, 6]
];

function createEmptyBoard() {
  return Array(9).fill(null);
}

function getWinner(board) {
  for (const [a, b, c] of WIN_LINES) {
    const v = board[a];
    if (v && v === board[b] && v === board[c]) return v;
  }
  return null;
}

function isDraw(board) {
  return !getWinner(board) && board.every((c) => c);
}

function availableMoves(board) {
  const moves = [];
  for (let i = 0; i < board.length; i++) if (!board[i]) moves.push(i);
  return moves;
}

function pickRobotMove(board, robotMark, humanMark) {
  // 1) Win if possible
  for (const i of availableMoves(board)) {
    const b = board.slice();
    b[i] = robotMark;
    if (getWinner(b) === robotMark) return i;
  }
  // 2) Block human win
  for (const i of availableMoves(board)) {
    const b = board.slice();
    b[i] = humanMark;
    if (getWinner(b) === humanMark) return i;
  }
  // 3) Prefer center, corners, then edges
  const pref = [4, 0, 2, 6, 8, 1, 3, 5, 7];
  for (const i of pref) if (!board[i]) return i;
  return null;
}

function cellLabel(v) {
  if (v === "X") return "❌";
  if (v === "O") return "⭕";
  return "·";
}

function renderBoardText(board) {
  const row = (r) => board.slice(r * 3, r * 3 + 3).map(cellLabel).join(" ");
  return [row(0), row(1), row(2)].join("\n");
}

function buildBoardKeyboard(board, gameId) {
  const rows = [];
  for (let r = 0; r < 3; r++) {
    const row = [];
    for (let c = 0; c < 3; c++) {
      const idx = r * 3 + c;
      const text = cellLabel(board[idx]);
      row.push({ text, callback_data: `mv:${gameId}:${idx}` });
    }
    rows.push(row);
  }
  return rows;
}

module.exports = {
  createEmptyBoard,
  getWinner,
  isDraw,
  availableMoves,
  pickRobotMove,
  renderBoardText,
  buildBoardKeyboard
};

