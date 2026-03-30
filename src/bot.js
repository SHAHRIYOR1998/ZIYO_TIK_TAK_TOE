require("dotenv").config();
const { Telegraf, Markup } = require("telegraf");
const {
  createEmptyBoard,
  getWinner,
  isDraw,
  pickRobotMove,
  renderBoardText,
  buildBoardKeyboard
} = require("./game");

const token = process.env.BOT_TOKEN;
if (!token) {
  // eslint-disable-next-line no-console
  console.error("Missing BOT_TOKEN. Create .env from .env.example");
  process.exit(1);
}

const bot = new Telegraf(token);

/**
 * In-memory state (simple, single-process).
 * If you restart the bot, current games/invites are lost.
 */
const usersByUsername = new Map(); // "isomdevs" -> userId
const games = new Map(); // gameId -> game
const userToGameId = new Map(); // userId -> gameId
const invites = new Map(); // inviteId -> invite

// Minimal session without extra dependency:
// Telegraf has no session by default, so we attach a tiny in-memory session per user.
const sessions = new Map(); // userId -> { pendingFriendSearch?: boolean }
bot.use(async (ctx, next) => {
  const uid = ctx.from?.id;
  if (uid) {
    if (!sessions.has(uid)) sessions.set(uid, {});
    ctx.session = sessions.get(uid);
  } else {
    ctx.session = {};
  }
  return next();
});

function nowId(prefix) {
  return `${prefix}_${Date.now()}_${Math.random().toString(16).slice(2)}`;
}

function normalizeUsername(input) {
  if (!input) return null;
  const s = String(input).trim();
  if (!s) return null;
  return s.startsWith("@") ? s.slice(1).toLowerCase() : s.toLowerCase();
}

function mainMenuKeyboard() {
  return Markup.inlineKeyboard([
    [Markup.button.callback("🤖 Robot bilan o'ynash", "menu:bot")],
    [Markup.button.callback("👥 Sherik bilan o'ynash", "menu:friend")]
  ]);
}

function postGameKeyboard(gameId) {
  return Markup.inlineKeyboard([
    [Markup.button.callback("🔁 Qayta o'ynash", `re:${gameId}`)],
    [Markup.button.callback("🔎 Boshqa sherik bilan o'ynash", "menu:friend")]
  ]);
}

function boardKeyboardMarkup(game) {
  const grid = buildBoardKeyboard(game.board, game.id);
  return Markup.inlineKeyboard(grid);
}

function gameHeader(game, viewerId) {
  if (game.type === "bot") {
    const human = game.players.find((p) => p.id === viewerId);
    return `🎮 Robotga qarshi o'yin\nSiz: ${human?.mark ?? "X"} | Robot: ${human?.mark === "X" ? "O" : "X"}`;
  }

  const me = game.players.find((p) => p.id === viewerId);
  const other = game.players.find((p) => p.id !== viewerId);
  const otherName = other?.username ? `@${other.username}` : other?.firstName ?? "Sherik";
  return `🎮 Sherik bilan o'yin\nSiz: ${me?.mark ?? "X"} | Sherik (${otherName}): ${other?.mark ?? "O"}`;
}

function statusLine(game) {
  const winner = getWinner(game.board);
  if (winner) return `🏁 G'olib: ${winner}`;
  if (isDraw(game.board)) return "🤝 Durang!";
  const p = game.players.find((x) => x.id === game.turnUserId);
  const name = p?.username ? `@${p.username}` : p?.firstName ?? "O'yinchi";
  return `⏳ Navbat: ${name} (${p?.mark ?? "?"})`;
}

async function safeEditOrSend(ctxOrBot, chatId, messageId, text, extra) {
  try {
    if (messageId) {
      await ctxOrBot.telegram.editMessageText(chatId, messageId, undefined, text, extra);
      return { chatId, messageId };
    }
  } catch (_) {
    // ignore (message may be too old / already edited / not found)
  }
  const sent = await ctxOrBot.telegram.sendMessage(chatId, text, extra);
  return { chatId: sent.chat.id, messageId: sent.message_id };
}

async function renderToPlayer(ctx, game, playerId) {
  const p = game.players.find((x) => x.id === playerId);
  if (!p) return;

  const text = [
    gameHeader(game, playerId),
    "",
    renderBoardText(game.board),
    "",
    statusLine(game)
  ].join("\n");

  const finished = !!getWinner(game.board) || isDraw(game.board);
  const extra = finished ? postGameKeyboard(game.id) : boardKeyboardMarkup(game);

  const ref = game.messages.get(playerId) || null;
  const updated = await safeEditOrSend(
    ctx,
    p.chatId,
    ref?.messageId,
    text,
    { ...extra, disable_web_page_preview: true }
  );
  game.messages.set(playerId, updated);
}

async function renderGame(ctx, game) {
  await Promise.all(game.players.map((p) => renderToPlayer(ctx, game, p.id)));
}

function endGameIfFinished(game) {
  const winner = getWinner(game.board);
  if (winner || isDraw(game.board)) {
    game.finished = true;
    return true;
  }
  return false;
}

function ensureUserProfile(ctx) {
  const from = ctx.from;
  if (!from) return null;
  if (from.username) usersByUsername.set(from.username.toLowerCase(), from.id);
  return {
    id: from.id,
    username: from.username ? from.username.toLowerCase() : null,
    firstName: from.first_name || "User",
    chatId: ctx.chat?.id ?? from.id
  };
}

function clearUserGame(userId) {
  const gid = userToGameId.get(userId);
  if (!gid) return;
  const game = games.get(gid);
  if (game) {
    for (const p of game.players) userToGameId.delete(p.id);
    games.delete(gid);
  } else {
    userToGameId.delete(userId);
  }
}

function createBotGame(human) {
  const id = nowId("g");
  const humanMark = "X";
  const robotMark = "O";
  const game = {
    id,
    type: "bot",
    board: createEmptyBoard(),
    players: [
      { ...human, mark: humanMark },
      { id: 0, username: "robot", firstName: "Robot", chatId: human.chatId, mark: robotMark }
    ],
    turnUserId: human.id,
    finished: false,
    messages: new Map()
  };
  games.set(id, game);
  userToGameId.set(human.id, id);
  return game;
}

function createFriendGame(p1, p2) {
  const id = nowId("g");
  const game = {
    id,
    type: "friend",
    board: createEmptyBoard(),
    players: [
      { ...p1, mark: "X" },
      { ...p2, mark: "O" }
    ],
    turnUserId: p1.id,
    finished: false,
    messages: new Map()
  };
  games.set(id, game);
  userToGameId.set(p1.id, id);
  userToGameId.set(p2.id, id);
  return game;
}

async function startMenu(ctx) {
  ensureUserProfile(ctx);
  await ctx.reply(
    "TicTacToe botiga xush kelibsiz.\nQuyidagidan birini tanlang:",
    mainMenuKeyboard()
  );
}

bot.start(startMenu);
bot.command("start", startMenu);

bot.on("message", async (ctx) => {
  const me = ensureUserProfile(ctx);
  if (!me) return;
  const text = ctx.message?.text;
  if (!text) return;

  // If user is in "awaiting username" mode, treat their next text as username
  const pending = ctx.session?.pendingFriendSearch;
  if (pending) {
    ctx.session.pendingFriendSearch = false;
    const target = normalizeUsername(text);
    if (!target) {
      await ctx.reply("Username noto'g'ri. Masalan: @isomdevs");
      return;
    }
    if (!usersByUsername.has(target)) {
      await ctx.reply(
        "Bu username foydalanuvchi hali botda ko'rinmadi.\nU avval botga /start yuborsin, keyin qayta urinib ko'ring."
      );
      return;
    }
    const targetId = usersByUsername.get(target);
    if (targetId === me.id) {
      await ctx.reply("O'zingizni taklif qila olmaysiz 🙂");
      return;
    }

    // If either is in a game, clear it (simple behavior)
    clearUserGame(me.id);
    clearUserGame(targetId);

    const inviteId = nowId("inv");
    invites.set(inviteId, {
      id: inviteId,
      fromId: me.id,
      from: me,
      toId: targetId,
      toUsername: target,
      status: "pending",
      createdAt: Date.now()
    });

    await ctx.reply(`✅ Taklif yuborildi: @${target}. Tasdiqlasa o'yin boshlanadi.`);
    await ctx.telegram.sendMessage(
      targetId,
      `Sizga o'yin taklifi: @${me.username || me.firstName}\nQabul qilasizmi?`,
      Markup.inlineKeyboard([
        [
          Markup.button.callback("✅ Qabul qilish", `inv:acc:${inviteId}`),
          Markup.button.callback("❌ Rad etish", `inv:rej:${inviteId}`)
        ]
      ])
    );
  }
});

bot.action(/^menu:(bot|friend)$/, async (ctx) => {
  const me = ensureUserProfile(ctx);
  if (!me) return;
  const mode = ctx.match[1];

  if (mode === "bot") {
    clearUserGame(me.id);
    const game = createBotGame(me);
    await ctx.answerCbQuery();
    await renderGame(ctx, game);
    return;
  }

  // friend
  await ctx.answerCbQuery();
  ctx.session.pendingFriendSearch = true;
  await ctx.reply("Sherik username'ini yuboring. Masalan: @isomdevs");
});

bot.action(/^inv:(acc|rej):(.+)$/, async (ctx) => {
  const me = ensureUserProfile(ctx);
  if (!me) return;
  const decision = ctx.match[1];
  const inviteId = ctx.match[2];
  const inv = invites.get(inviteId);
  if (!inv || inv.status !== "pending") {
    await ctx.answerCbQuery("Taklif topilmadi yoki eskirgan.");
    return;
  }
  if (inv.toId !== me.id) {
    await ctx.answerCbQuery("Bu taklif siz uchun emas.");
    return;
  }

  if (decision === "rej") {
    inv.status = "rejected";
    await ctx.answerCbQuery("Rad etildi.");
    await ctx.editMessageText("❌ Taklif rad etildi.");
    await ctx.telegram.sendMessage(inv.fromId, `❌ @${inv.toUsername} taklifingizni rad etdi.`);
    return;
  }

  inv.status = "accepted";
  await ctx.answerCbQuery("Qabul qilindi!");
  await ctx.editMessageText("✅ Taklif qabul qilindi. O'yin boshlanmoqda...");

  clearUserGame(inv.fromId);
  clearUserGame(inv.toId);

  const fromProfile = inv.from;
  const toProfile = me;
  const game = createFriendGame(fromProfile, toProfile);
  await ctx.telegram.sendMessage(inv.fromId, "✅ Taklif qabul qilindi. O'yin boshlandi!");
  await renderGame(ctx, game);
});

bot.action(/^mv:(.+):(\d)$/, async (ctx) => {
  const me = ensureUserProfile(ctx);
  if (!me) return;
  const gameId = ctx.match[1];
  const idx = Number(ctx.match[2]);
  const game = games.get(gameId);
  if (!game) {
    await ctx.answerCbQuery("O'yin topilmadi.");
    return;
  }

  if (game.finished) {
    await ctx.answerCbQuery("O'yin tugagan.");
    await renderGame(ctx, game);
    return;
  }

  if (userToGameId.get(me.id) !== gameId) {
    await ctx.answerCbQuery("Bu o'yin sizniki emas.");
    return;
  }

  if (game.turnUserId !== me.id) {
    await ctx.answerCbQuery("Hozir navbat sizda emas.");
    return;
  }

  if (game.board[idx]) {
    await ctx.answerCbQuery("Bu katak band.");
    return;
  }

  const player = game.players.find((p) => p.id === me.id);
  if (!player) {
    await ctx.answerCbQuery("O'yinchi topilmadi.");
    return;
  }

  game.board[idx] = player.mark;
  endGameIfFinished(game);

  // Next turn
  if (!game.finished) {
    if (game.type === "friend") {
      const other = game.players.find((p) => p.id !== me.id);
      game.turnUserId = other.id;
    } else {
      // bot move immediately
      game.turnUserId = me.id; // keep "turn" concept simple; bot moves right after human
      const humanMark = player.mark;
      const robotMark = humanMark === "X" ? "O" : "X";
      const mv = pickRobotMove(game.board, robotMark, humanMark);
      if (mv !== null) game.board[mv] = robotMark;
      endGameIfFinished(game);
      game.turnUserId = me.id;
    }
  }

  await ctx.answerCbQuery();
  await renderGame(ctx, game);
});

bot.action(/^re:(.+)$/, async (ctx) => {
  const me = ensureUserProfile(ctx);
  if (!me) return;
  const gameId = ctx.match[1];
  const game = games.get(gameId);
  if (!game) {
    await ctx.answerCbQuery("O'yin topilmadi.");
    return;
  }
  if (userToGameId.get(me.id) !== gameId) {
    await ctx.answerCbQuery("Bu o'yin sizniki emas.");
    return;
  }

  // Replay: no invites. Same opponent if friend-game; bot-game stays bot.
  if (game.type === "bot") {
    const human = game.players.find((p) => p.id === me.id);
    clearUserGame(me.id);
    const ng = createBotGame(human);
    await ctx.answerCbQuery();
    await renderGame(ctx, ng);
    return;
  }

  // friend replay: both must still exist in game
  const p1 = game.players[0];
  const p2 = game.players[1];
  clearUserGame(p1.id);
  clearUserGame(p2.id);

  const ng = createFriendGame(p1, p2);
  await ctx.answerCbQuery();
  await renderGame(ctx, ng);
});

bot.launch().then(() => {
  // eslint-disable-next-line no-console
  console.log("Bot started.");
});

process.once("SIGINT", () => bot.stop("SIGINT"));
process.once("SIGTERM", () => bot.stop("SIGTERM"));

