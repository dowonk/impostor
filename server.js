'use strict';

const path = require('path');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const { Server } = require('socket.io');

const PORT = process.env.PORT || 3000;
const MIN_PLAYERS = 3;
const DISCUSSION_MIN = 3 * 60;
const DISCUSSION_MAX = 20 * 60;
const VOTE_MIN = 60;
const VOTE_MAX = 5 * 60;
const GUESS_MIN = 30;
const GUESS_MAX = 5 * 60;
// Time the vote result overlay stays on screen for each voted-out player.
// It matches the client overlay: 3s for the vote text + 3s for the role.
const REVEAL_MS_PER_PLAYER = 6000;
const REVEAL_BUFFER_MS = 600;
// Time the guess result overlay stays on screen. It matches the client
// overlay: 3s for the guess, 3s for the question, 3s for the answer.
const GUESS_REVEAL_MS_PER_STEP = 3000;
const GUESS_REVEAL_STEPS = 3;
const MAX_WORD = 32;
const MAX_CLUE = 24;
const MAX_GUESS = 40;
// A room closes when nothing happens in it for 30 minutes.
const INACTIVE_TIMEOUT_MS = 30 * 60 * 1000;
const INACTIVE_CHECK_MS = 30 * 1000;

const app = express();
app.disable('x-powered-by');
app.use(express.static(path.join(__dirname, 'public')));

const server = http.createServer(app);
const io = new Server(server);

/**
 * Every room has its own internal id, its own host, and its own players.
 * The id is never shown. Players join open rooms from the active games list.
 * The host is not a player: they pick the words, set the timer, and run the
 * room but never receive a word, give a clue, vote, or guess.
 */
const rooms = new Map();

let roomSeq = 0;

// Internal id only. It is never shown to players.
function generateRoomId() {
  roomSeq += 1;
  return `room-${roomSeq}-${crypto.randomBytes(4).toString('hex')}`;
}

/* ------------------------------ helpers ------------------------------ */

function cleanName(raw) {
  if (typeof raw !== 'string') return null;
  const name = raw.replace(/\s+/g, ' ').trim();
  const length = Array.from(name).length;
  if (length < 1) return null;
  if (!/[\p{L}\p{N}]/u.test(name)) return null;
  if (/[\u0000-\u001f\u007f]/.test(name)) return null;
  return name;
}

function cleanWord(raw, maxLength = MAX_WORD) {
  if (typeof raw !== 'string') return null;
  const word = raw.replace(/\s+/g, ' ').trim();
  const length = Array.from(word).length;
  if (length < 1 || length > maxLength) return null;
  if (!/[\p{L}\p{N}]/u.test(word)) return null;
  if (/[\u0000-\u001f\u007f]/.test(word)) return null;
  return word;
}

function cleanClue(raw) {
  if (typeof raw !== 'string') return null;
  const clue = raw.trim();
  const length = Array.from(clue).length;
  if (length < 1 || length > MAX_CLUE) return null;
  // One word only: letters/numbers with optional internal hyphens or apostrophes.
  if (!/^[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*$/u.test(clue)) return null;
  return clue;
}

function cleanGuess(raw) {
  return cleanWord(raw, MAX_GUESS);
}

function normalizeWord(raw) {
  return String(raw || '')
    .toLocaleLowerCase()
    .replace(/[’]/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function reply(ack, ok, error) {
  if (typeof ack !== 'function') return;
  if (ok) ack({ ok: true });
  else ack({ ok: false, error: error || 'Something went wrong. Try again.' });
}

// Fisher-Yates shuffle with a cryptographic random source.
function shuffledIds(ids) {
  const copy = ids.slice();
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = crypto.randomInt(i + 1);
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

/* ------------------------------ room ------------------------------ */

function createRoom(roomId) {
  const game = {
    phase: 'lobby',
    roundId: 0,
    hostId: null,
    hostName: null,
    players: new Map(),
    spectators: new Map(),
    // Host choice from the lobby slider. null means use the default 20% split.
    impostorChoice: null,
    crewWord: null,
    impostorWord: null,
    timerSec: null,
    voteSec: null,
    guessSec: null,
    deadline: null,
    clueOrder: [],
    votes: new Map(),
    // Discussion question marks, keyed by the marked player's id. Each value is
    // the set of players who clicked that player, in click order.
    questionMarks: new Map(),
    // Order in which vote counts changed, used to break ties by who reached the top first.
    voteLog: [],
    voteSeq: 0,
    votedOut: [],
    guesses: new Map(),
    outcome: null,
    reason: null,
    pendingResult: null
  };

  let discussionTimer = null;
  let voteTimer = null;
  let guessTimer = null;
  let revealTimer = null;

  // Last time anything happened in this room.
  let lastActivity = Date.now();

  function touch() {
    lastActivity = Date.now();
  }

  function isInactive(now) {
    return now - lastActivity > INACTIVE_TIMEOUT_MS;
  }

  function maxImpostors(playerCount) {
    return Math.max(1, playerCount - 1);
  }

  function impostorCount(playerCount) {
    const formula = Math.max(1, Math.round(playerCount * 0.2));
    const wanted = game.impostorChoice == null ? formula : game.impostorChoice;
    return Math.max(1, Math.min(maxImpostors(playerCount), wanted));
  }

  function nameTaken(name) {
    const key = name.toLocaleLowerCase();
    if (game.hostName && game.hostName.toLocaleLowerCase() === key) return true;
    for (const player of game.players.values()) {
      if (player.name.toLocaleLowerCase() === key) return true;
    }
    return false;
  }

  // Players who join from the room list get a simple automatic name.
  function nextPlayerName() {
    for (let i = 1; i < 1000; i += 1) {
      const name = `Player ${i}`;
      if (!nameTaken(name)) return name;
    }
    return null;
  }

  // Joining from the room list: players join an open room, anyone else watches.
  function autoJoin(socket, payload, ack) {
    if (game.players.has(socket.id) || isHost(socket)) {
      return reply(ack, false, 'You already joined this room.');
    }
    if (game.phase === 'lobby' || game.phase === 'setup') {
      let name = cleanName(payload && payload.name);
      if (name && nameTaken(name)) {
        return reply(ack, false, 'That name is taken in this room. Try another name.');
      }
      if (!name) name = nextPlayerName();
      if (!name) return reply(ack, false, 'This room is full.');
      return joinPlayer(socket, { name }, ack);
    }
    return joinSpectator(socket, payload, ack);
  }

  function connectedSpectators() {
    return Array.from(game.spectators.values()).filter((spectator) => spectator.connected);
  }

  function summary() {
    return {
      id: roomId,
      phase: game.phase,
      hostName: game.hostName,
      playerCount: connectedPlayers().length,
      started: game.phase !== 'lobby' && game.phase !== 'setup'
    };
  }

  function isHost(socket) {
    return Boolean(socket && game.hostId && socket.id === game.hostId);
  }

  function clearDiscussionTimer() {
    if (discussionTimer) {
      clearTimeout(discussionTimer);
      discussionTimer = null;
    }
  }

  function clearVoteTimer() {
    if (voteTimer) {
      clearTimeout(voteTimer);
      voteTimer = null;
    }
  }

  function clearGuessTimer() {
    if (guessTimer) {
      clearTimeout(guessTimer);
      guessTimer = null;
    }
  }

  function clearRevealTimer() {
    if (revealTimer) {
      clearTimeout(revealTimer);
      revealTimer = null;
    }
  }

  function clearAllTimers() {
    clearDiscussionTimer();
    clearVoteTimer();
    clearGuessTimer();
    clearRevealTimer();
  }

  function clearRoundData() {
    clearAllTimers();
    game.crewWord = null;
    game.impostorWord = null;
    game.timerSec = null;
    game.voteSec = null;
    game.guessSec = null;
    game.deadline = null;
    game.clueOrder = [];
    game.votes.clear();
    game.questionMarks.clear();
    game.voteLog = [];
    game.voteSeq = 0;
    game.votedOut = [];
    game.guesses.clear();
    game.outcome = null;
    game.reason = null;
    game.pendingResult = null;
    for (const player of game.players.values()) {
      player.role = null;
      player.clue = null;
    }
  }

  function resetToLobby() {
    clearRoundData();
    // Each round starts again with the default 1/5 impostor split.
    game.impostorChoice = null;
    // With a host in the room, the room goes straight to round setup.
    game.phase = game.hostId ? 'setup' : 'lobby';
  }

  function startSetup() {
    clearRoundData();
    game.roundId += 1;
    game.phase = 'setup';
  }

  function connectedPlayers() {
    return Array.from(game.players.values()).filter((player) => player.connected);
  }

  function allPlayersClued() {
    const active = connectedPlayers();
    if (active.length === 0) return false;
    for (const player of active) {
      if (!player.clue) return false;
    }
    return true;
  }

  // Every impostor still at the table can guess, even one who was voted out.
  function getPresentSurvivors() {
    const impostors = [];
    for (const player of game.players.values()) {
      if (player.role === 'impostor' && player.connected) {
        impostors.push(player);
      }
    }
    return impostors;
  }

  // The first present player in the random clue order who still has no clue.
  function nextCluePlayer() {
    for (const id of game.clueOrder) {
      const player = game.players.get(id);
      if (player && player.connected && !player.clue) return player;
    }
    return null;
  }

  // Current vote total for each seated player. Each voter counts at most once per target.
  function voteTally() {
    const counts = new Map();
    for (const player of game.players.values()) counts.set(player.id, 0);
    for (const [voterId, targets] of game.votes.entries()) {
      if (!game.players.has(voterId)) continue;
      for (const targetId of new Set(targets)) {
        if (counts.has(targetId)) counts.set(targetId, counts.get(targetId) + 1);
      }
    }
    return counts;
  }

  // Step number of the first vote change that lifted this player to `topCount` (or higher).
  function firstReachedSeq(targetId, topCount) {
    if (topCount <= 0) return Number.POSITIVE_INFINITY;
    let count = 0;
    for (const entry of game.voteLog) {
      if (entry.targetId !== targetId) continue;
      count += entry.delta;
      if (count >= topCount) return entry.seq;
    }
    return Number.POSITIVE_INFINITY;
  }

  // Most votes first. Ties go to whoever reached that vote count first.
  function compareByVotes(counts) {
    return (a, b) => {
      const diff = (counts.get(b.id) || 0) - (counts.get(a.id) || 0);
      if (diff !== 0) return diff;
      const aSeq = firstReachedSeq(a.id, counts.get(a.id) || 0);
      const bSeq = firstReachedSeq(b.id, counts.get(b.id) || 0);
      if (aSeq === bSeq) return 0;
      return aSeq - bSeq;
    };
  }

  function assignRoles() {
    const ids = shuffledIds(Array.from(game.players.keys()));
    // A random player gives the first clue, then the host follows this order.
    game.clueOrder = shuffledIds(Array.from(game.players.keys()));
    const impostors = impostorCount(ids.length);
    ids.forEach((id, index) => {
      const player = game.players.get(id);
      player.role = index < impostors ? 'impostor' : 'crew';
      player.clue = null;
    });
  }

  /* ------------------------------ views ------------------------------ */

  function lobbyView() {
    // Only show players who are currently in the room.
    const present = Array.from(game.players.values()).filter((player) => player.connected);
    const count = present.length;
    const hasPreview = count >= MIN_PLAYERS;
    return {
      phase: game.phase,
      hostPresent: Boolean(game.hostId),
      hostName: game.hostName,
      canJoin: game.phase === 'lobby' || game.phase === 'setup',
      canHost: !game.hostId && (game.phase === 'lobby' || game.phase === 'setup'),
      canSpectate: ['clue', 'discussion', 'voting', 'reveal', 'guess', 'guessReveal', 'results'].includes(game.phase),
      playerCount: count,
      players: present.map((player) => ({
        id: player.id,
        name: player.name,
        connected: player.connected
      })),
      spectators: connectedSpectators().map((spectator) => ({ id: spectator.id, name: spectator.name })),
      minPlayers: MIN_PLAYERS,
      preview: hasPreview
        ? { crew: count - impostorCount(count), impostors: impostorCount(count) }
        : null,
      serverNow: Date.now()
    };
  }

  function questionMarksFor(targetId, viewerId) {
    if (game.phase !== 'discussion') return [];
    const markerIds = game.questionMarks.get(targetId);
    if (!markerIds) return [];
    return Array.from(markerIds)
      .filter((markerId) => game.players.has(markerId))
      .map((markerId) => ({ mine: Boolean(viewerId) && markerId === viewerId }));
  }

  function baseView(viewerRole, viewerId = null) {
    const players = Array.from(game.players.values());
    const count = players.length;
    const hasRoles = count >= MIN_PLAYERS;
    const showClues = ['clue', 'discussion', 'voting', 'reveal', 'guess', 'guessReveal', 'results'].includes(game.phase);
    const counts = voteTally();
    const firstGuess = game.guesses.size > 0 ? Array.from(game.guesses.values())[0] : null;
    const orderedPlayers = ['voting', 'reveal', 'guess', 'guessReveal'].includes(game.phase)
      ? players.slice().sort(compareByVotes(counts))
      : players;

    return {
      phase: game.phase,
      roundId: game.roundId,
      hostName: game.hostName,
      playerCount: count,
      minPlayers: MIN_PLAYERS,
      impostorCount: hasRoles ? impostorCount(count) : null,
      crewCount: hasRoles ? count - impostorCount(count) : null,
      timerSec: game.timerSec,
      voteSec: game.voteSec,
      guessSec: game.guessSec,
      deadline: ['discussion', 'voting', 'guess'].includes(game.phase) ? game.deadline : null,
      serverNow: Date.now(),
      // Only the host is shown both words before the reveal.
      words:
        viewerRole === 'host' && game.crewWord
          ? { crew: game.crewWord, impostor: game.impostorWord }
          : null,
      voteCounts: ['voting', 'reveal', 'guess', 'guessReveal'].includes(game.phase)
        ? orderedPlayers.map((player) => ({
            id: player.id,
            name: player.name,
            count: counts.get(player.id) || 0
          }))
        : null,
      // Shown on the guess result overlay once the impostors enter a guess.
      guessReveal:
        game.phase === 'guessReveal' && firstGuess
          ? { guess: firstGuess.text, crewWord: game.crewWord, correct: firstGuess.correct }
          : null,
      // Only the roles of voted-out players during the vote reveal.
      votedOutRoles:
        game.phase === 'reveal'
          ? game.votedOut
              .map((id) => game.players.get(id))
              .filter(Boolean)
              .map((player) => ({ id: player.id, role: player.role }))
          : null,
      players: players.map((player) => {
        const rawTargets = game.votes.get(player.id);
        return {
          id: player.id,
          name: player.name,
          clue: showClues && player.clue ? player.clue : null,
          connected: player.connected,
          // Player list roles show for the host and for everyone once the guess phase starts.
          role:
            viewerRole === 'host' || game.phase === 'guess' || game.phase === 'guessReveal'
              ? player.role
              : undefined,
          hasVoted: hasRawVote(player.id),
          votedFor: rawTargets
            ? rawTargets.filter((targetId) => game.players.has(targetId))
            : null,
          isVotedOut: game.votedOut.includes(player.id),
          questionMarks: questionMarksFor(player.id, viewerId)
        };
      }),
      spectators: connectedSpectators().map((spectator) => ({ id: spectator.id, name: spectator.name }))
    };
  }

  function hasRawVote(id) {
    return game.votes.has(id);
  }

  function hostView() {
    const view = baseView('host');
    view.you = { role: 'host', id: game.hostId, name: game.hostName };

    if (game.phase === 'clue') {
      const turn = nextCluePlayer();
      view.clueTurn = turn ? { id: turn.id, name: turn.name } : null;
    }

    if (game.phase === 'guess' || game.phase === 'guessReveal') {
      const survivors = getPresentSurvivors();
      view.guessProgress = {
        submitted: survivors.filter((player) => game.guesses.has(player.id)).length,
        needed: survivors.length,
        guessers: survivors.map((player) => ({
          id: player.id,
          name: player.name,
          submitted: game.guesses.has(player.id)
        }))
      };
    }

    if (game.phase === 'results') {
      view.reveal = buildReveal(true);
    }

    return view;
  }

  function playerView(id) {
    const player = game.players.get(id);
    const view = baseView('player', id);
    const inRound = ['clue', 'discussion', 'voting', 'reveal', 'guess', 'guessReveal'].includes(game.phase);
    const isOut = game.votedOut.includes(id);

    // Players never learn their role or anyone else's from the server.
    // They only get their own word.
    view.you = {
      role: 'player',
      id,
      name: player.name,
      word: inRound && player.role
        ? player.role === 'crew'
          ? game.crewWord
          : game.impostorWord
        : null,
      clue: player.clue,
      hasVoted: game.votes.has(id),
      votesAllowed:
        game.phase === 'voting' && game.players.size >= MIN_PLAYERS
          ? impostorCount(game.players.size)
          : 0,
      isVotedOut: isOut,
      isClueTurn: game.phase === 'clue' && Boolean(nextCluePlayer()) && nextCluePlayer().id === id,
      isGuesser: game.phase === 'guess' && player.role === 'impostor',
      hasGuessed: game.guesses.has(id)
    };

    if (game.phase === 'clue') {
      const turn = nextCluePlayer();
      view.clueTurn = turn ? { id: turn.id, name: turn.name } : null;
    }

    if (game.phase === 'guess' || game.phase === 'guessReveal') {
      const survivors = getPresentSurvivors();
      view.guessProgress = {
        submitted: survivors.filter((impostor) => game.guesses.has(impostor.id)).length,
        needed: survivors.length
      };
    }

    if (game.phase === 'results') {
      view.reveal = buildReveal(false);
    }

    return view;
  }

  function spectatorView(socketId) {
    const view = baseView('spectator');
    const spectator = game.spectators.get(socketId);
    view.you = { role: 'spectator', id: socketId || null, name: spectator ? spectator.name : 'Spectator' };

    if (game.phase === 'clue') {
      const turn = nextCluePlayer();
      view.clueTurn = turn ? { id: turn.id, name: turn.name } : null;
    }

    if (game.phase === 'guess' || game.phase === 'guessReveal') {
      const survivors = getPresentSurvivors();
      view.guessProgress = {
        submitted: survivors.filter((player) => game.guesses.has(player.id)).length,
        needed: survivors.length
      };
    }

    if (game.phase === 'results') {
      view.reveal = buildReveal(false);
    }

    return view;
  }

  function buildReveal(forHost) {
    const players = Array.from(game.players.values());
    const names = new Map(players.map((player) => [player.id, player.name]));

    const votes = players.map((voter) => {
      const rawTargets = game.votes.get(voter.id);
      return {
        voterId: voter.id,
        voterName: voter.name,
        didVote: Boolean(rawTargets),
        targetIds: rawTargets
          ? rawTargets.filter((targetId) => game.players.has(targetId))
          : []
      };
    });

    const counts = voteTally();
    const orderedPlayers = players.slice().sort(compareByVotes(counts));

    const voteCounts = orderedPlayers.map((player) => ({
      id: player.id,
      name: player.name,
      count: counts.get(player.id) || 0
    }));

    const guesses = Array.from(game.guesses.entries())
      .filter(([id]) => game.players.has(id))
      .map(([id, guess]) => ({
        id,
        name: names.get(id),
        guess: guess.text,
        correct: guess.correct
      }));

    return {
      outcome: game.outcome,
      reason: game.reason,
      crewWord: game.crewWord,
      impostorWord: game.impostorWord,
      timerSec: game.timerSec,
      voteSec: game.voteSec,
      votedOutIds: game.votedOut.filter((id) => game.players.has(id)),
      voteCounts,
      votes,
      roles: orderedPlayers.map((player) => ({
        id: player.id,
        name: player.name,
        role: player.role,
        clue: player.clue,
        isVotedOut: game.votedOut.includes(player.id)
      })),
      guesses
    };
  }

  function roomSockets() {
    const list = [];
    for (const socket of io.sockets.sockets.values()) {
      if (socket.data.room === roomId) list.push(socket);
    }
    return list;
  }

  function broadcast() {
    touch();
    for (const socket of roomSockets()) {
      if (game.hostId && socket.id === game.hostId) {
        socket.emit('state', hostView());
      } else if (game.players.has(socket.id)) {
        socket.emit('state', playerView(socket.id));
      } else if (socket.data.role === 'spectator') {
        socket.emit('state', spectatorView(socket.id));
      } else {
        socket.emit('lobby', lobbyView());
      }
    }
    broadcastRooms();
  }

  function notice(message) {
    for (const socket of roomSockets()) {
      socket.emit('notice', { message });
    }
  }

  /* ------------------------------ game flow ------------------------------ */

  function startDiscussion() {
    clearDiscussionTimer();
    game.phase = 'discussion';
    game.deadline = Date.now() + game.timerSec * 1000;
    const expectedDeadline = game.deadline;

    discussionTimer = setTimeout(() => {
      if (game.phase !== 'discussion' || game.deadline !== expectedDeadline) return;
      discussionTimer = null;
      startVoting();
    }, game.timerSec * 1000);

    broadcast();
  }

  function startVoting() {
    clearDiscussionTimer();
    clearVoteTimer();
    game.questionMarks.clear();
    game.phase = 'voting';
    game.deadline = Date.now() + game.voteSec * 1000;
    const expectedDeadline = game.deadline;

    voteTimer = setTimeout(() => {
      if (game.phase !== 'voting' || game.deadline !== expectedDeadline) return;
      voteTimer = null;
      resolveVotes();
    }, game.voteSec * 1000);

    broadcast();
  }

  function finishGame(outcome, reason) {
    clearAllTimers();
    game.phase = 'results';
    game.deadline = null;
    game.outcome = outcome;
    game.reason = reason;
    broadcast();
  }

  function advanceClues() {
    if (game.phase !== 'clue') return;
    if (allPlayersClued()) startDiscussion();
    else broadcast();
  }

  function startGuessPhase() {
    clearGuessTimer();
    game.phase = 'guess';
    game.guesses.clear();
    game.deadline = Date.now() + game.guessSec * 1000;
    const expectedDeadline = game.deadline;

    guessTimer = setTimeout(() => {
      if (game.phase !== 'guess' || game.deadline !== expectedDeadline) return;
      guessTimer = null;
      finishGame('crew', 'guess_timeout');
    }, game.guessSec * 1000);

    broadcast();
  }

  // Show the guess result overlay first. When it finishes, the game moves on to
  // the results screen.
  function startGuessReveal(outcome, reason) {
    clearAllTimers();
    game.phase = 'guessReveal';
    game.deadline = null;
    const revealMs = GUESS_REVEAL_MS_PER_STEP * GUESS_REVEAL_STEPS + REVEAL_BUFFER_MS;

    revealTimer = setTimeout(() => {
      revealTimer = null;
      if (game.phase !== 'guessReveal') return;
      finishGame(outcome, reason);
    }, revealMs);

    broadcast();
  }

  // Show the vote result overlay first. When it finishes, the game moves on to
  // the guess phase or to the results screen.
  function startVoteReveal(next) {
    clearAllTimers();
    game.phase = 'reveal';
    game.deadline = null;
    game.pendingResult = next;
    const revealMs = REVEAL_MS_PER_PLAYER * Math.max(1, game.votedOut.length) + REVEAL_BUFFER_MS;

    revealTimer = setTimeout(() => {
      revealTimer = null;
      if (game.phase !== 'reveal') return;
      const pending = game.pendingResult;
      game.pendingResult = null;
      if (!pending) return;
      if (pending.type === 'guess') {
        startGuessPhase();
        return;
      }
      finishGame(pending.outcome, pending.reason);
    }, revealMs);

    broadcast();
  }

  function resolveVotes() {
    if (game.phase !== 'voting') return;
    clearVoteTimer();

    const players = Array.from(game.players.values());
    const counts = voteTally();

    // The players with the most votes go out: one for each impostor. On a tie,
    // the player who reached that vote count first goes out first.
    const suspectsOut = Math.max(1, impostorCount(players.length));
    const ranked = players
      .filter((player) => (counts.get(player.id) || 0) > 0)
      .sort(compareByVotes(counts));
    game.votedOut = ranked.slice(0, suspectsOut).map((player) => player.id);

    const impostors = players.filter((player) => player.role === 'impostor');
    const impostorsOut = impostors.filter((player) => game.votedOut.includes(player.id));

    // When every impostor is out, the crew wins. The one exception is a solo
    // impostor: they still get one guess at the crew word to steal the win.
    const allImpostorsOut = impostors.length > 0 && impostorsOut.length === impostors.length;
    let next;
    if (allImpostorsOut && impostors.length > 1) {
      next = { type: 'end', outcome: 'crew', reason: 'all_impostors_out' };
    } else if (impostorsOut.length > 0) {
      // If at least one impostor was voted out, the impostors get one guess at
      // the crew word after the vote result overlay finishes.
      next = { type: 'guess' };
    } else {
      // No impostor was voted out, so the impostors win.
      next = { type: 'end', outcome: 'impostors', reason: 'no_impostor_out' };
    }

    // Nobody to show in the overlay: move on right away.
    if (game.votedOut.length === 0) {
      if (next.type === 'guess') startGuessPhase();
      else finishGame(next.outcome, next.reason);
      return;
    }

    startVoteReveal(next);
  }

  function advanceVotes() {
    if (game.phase !== 'voting') return;
    broadcast();
  }

  function advanceGuess() {
    if (game.phase !== 'guess') return;
    broadcast();
  }

  /* ------------------------------ socket actions ------------------------------ */

  function joinPlayer(socket, payload, ack) {
    if (game.players.has(socket.id) || isHost(socket)) {
      return reply(ack, false, 'You already joined this lobby.');
    }

    const name = cleanName(payload && payload.name);
    if (!name) {
      return reply(ack, false, 'Enter a name that includes a letter or number.');
    }

    const key = name.toLocaleLowerCase();
    if (game.hostName && game.hostName.toLocaleLowerCase() === key) {
      return reply(ack, false, 'That name is already taken. Try another.');
    }

    let existing = null;
    for (const player of game.players.values()) {
      if (player.name.toLocaleLowerCase() === key) {
        existing = player;
        break;
      }
    }

    if (existing && existing.connected) {
      return reply(ack, false, 'That name is already in the lobby. Try another.');
    }

    if (!existing && game.phase !== 'lobby' && game.phase !== 'setup') {
      return reply(ack, false, 'A game is in progress. You can join when the host returns to the lobby.');
    }

    if (existing) {
      // Reclaim the seat that was kept when this player left.
      const oldId = existing.id;
      game.players.delete(oldId);
      existing.id = socket.id;
      existing.connected = true;
      game.players.set(socket.id, existing);

      if (game.votes.has(oldId)) {
        game.votes.set(socket.id, game.votes.get(oldId));
        game.votes.delete(oldId);
      }
      for (const [voterId, targets] of game.votes.entries()) {
        if (targets.includes(oldId)) {
          game.votes.set(voterId, targets.map((targetId) => (targetId === oldId ? socket.id : targetId)));
        }
      }
      for (const markerIds of game.questionMarks.values()) {
        if (markerIds.delete(oldId)) markerIds.add(socket.id);
      }
      if (game.questionMarks.has(oldId)) {
        const moved = game.questionMarks.get(oldId);
        game.questionMarks.delete(oldId);
        if (moved.size > 0) {
          if (!game.questionMarks.has(socket.id)) game.questionMarks.set(socket.id, new Set());
          for (const markerId of moved) game.questionMarks.get(socket.id).add(markerId);
        }
      }
      if (game.guesses.has(oldId)) {
        game.guesses.set(socket.id, game.guesses.get(oldId));
        game.guesses.delete(oldId);
      }
      game.votedOut = game.votedOut.map((id) => (id === oldId ? socket.id : id));
      game.clueOrder = game.clueOrder.map((id) => (id === oldId ? socket.id : id));
      game.voteLog = game.voteLog.map((entry) => (
        entry.targetId === oldId ? { ...entry, targetId: socket.id } : entry
      ));

      game.spectators.delete(socket.id);
      socket.data.role = 'player';
      reply(ack, true);
      broadcast();
      return;
    }

    game.players.set(socket.id, {
      id: socket.id,
      name,
      role: null,
      clue: null,
      connected: true
    });
    game.spectators.delete(socket.id);
    socket.data.role = 'player';
    reply(ack, true);
    broadcast();
  }

  function joinHost(socket, payload, ack) {
    if (game.hostId) {
      return reply(ack, false, 'A host already exists for this room. Only one host is allowed.');
    }
    if (game.phase !== 'lobby') {
      return reply(ack, false, 'A game is in progress. The host seat will open when the round ends.');
    }
    if (game.players.has(socket.id)) {
      return reply(ack, false, 'You already joined as a player.');
    }

    const name = cleanName(payload && payload.name);
    if (!name) {
      return reply(ack, false, 'Enter a name that includes a letter or number.');
    }
    if (nameTaken(name)) {
      return reply(ack, false, 'That name is already in the lobby. Use a different host name.');
    }

    game.hostId = socket.id;
    game.hostName = name;
    socket.data.role = 'host';
    startSetup();
    reply(ack, true);
    broadcast();
  }

  function joinSpectator(socket, payload, ack) {
    if (game.players.has(socket.id) || isHost(socket) || game.spectators.has(socket.id)) {
      return reply(ack, false, 'You are already in this game.');
    }

    const name = cleanName(payload && payload.name);
    if (!name) {
      return reply(ack, false, 'Enter a name that includes a letter or number.');
    }

    game.spectators.set(socket.id, { id: socket.id, name, connected: true });
    socket.data.role = 'spectator';
    reply(ack, true);
    broadcast();
  }

  function hostJoinSpectators(socket, payload, ack) {
    if (!isHost(socket)) return reply(ack, false, 'Only the host can join the spectators.');
    if (game.phase !== 'lobby' && game.phase !== 'setup') {
      return reply(ack, false, 'You can only join the spectators before the round starts.');
    }

    const name = game.hostName;
    game.hostId = null;
    game.hostName = null;
    resetToLobby();
    game.spectators.set(socket.id, { id: socket.id, name, connected: true });
    socket.data.role = 'spectator';
    reply(ack, true);
    broadcast();
  }

  function playerJoinSpectators(socket, payload, ack) {
    const player = game.players.get(socket.id);
    if (!player) return reply(ack, false, 'Only players can join the spectators.');
    if (game.phase !== 'lobby' && game.phase !== 'setup') {
      return reply(ack, false, 'You can only join the spectators before the round starts.');
    }

    game.players.delete(socket.id);
    game.spectators.set(socket.id, { id: socket.id, name: player.name, connected: true });
    socket.data.role = 'spectator';
    reply(ack, true);
    broadcast();
  }

  function hostJoinPlayers(socket, payload, ack) {
    if (!isHost(socket)) return reply(ack, false, 'Only the host can join the players.');
    if (game.phase !== 'lobby' && game.phase !== 'setup') {
      return reply(ack, false, 'You can only join the players before the round starts.');
    }

    const name = game.hostName;
    game.hostId = null;
    game.hostName = null;
    resetToLobby();
    game.players.set(socket.id, {
      id: socket.id,
      name,
      role: null,
      clue: null,
      connected: true
    });
    socket.data.role = 'player';
    reply(ack, true);
    notice(`${name} left the host seat and joined the players.`);
    broadcast();
  }

  function spectatorJoinPlayers(socket, payload, ack) {
    const spectator = game.spectators.get(socket.id);
    if (!spectator) return reply(ack, false, 'Only spectators can join the players.');
    if (game.phase !== 'lobby' && game.phase !== 'setup') {
      return reply(ack, false, 'You can only join the players before the round starts.');
    }
    joinPlayer(socket, { name: spectator.name }, ack);
  }

  function becomeHost(socket, payload, ack) {
    if (game.hostId) return reply(ack, false, 'A host already exists for this room.');
    if (game.phase !== 'lobby' && game.phase !== 'setup') {
      return reply(ack, false, 'You can only become host before the round starts.');
    }
    const player = game.players.get(socket.id);
    const spectator = game.spectators.get(socket.id);
    if (!player && !spectator) return reply(ack, false, 'Join the lobby first.');
    const name = player ? player.name : spectator.name;

    game.players.delete(socket.id);
    game.spectators.delete(socket.id);
    game.hostId = socket.id;
    game.hostName = name;
    socket.data.role = 'host';
    if (game.phase !== 'setup') startSetup();
    reply(ack, true);
    notice(`${name} is now the host.`);
    broadcast();
  }

  function kick(socket, payload, ack) {
    if (!isHost(socket)) return reply(ack, false, 'Only the host can kick players.');
    if (game.phase !== 'lobby' && game.phase !== 'setup') {
      return reply(ack, false, 'You can only kick players before the round starts.');
    }

    const playerId = payload && payload.playerId;
    const player = game.players.get(playerId);
    if (!player) return reply(ack, false, 'That player is not in the lobby.');

    game.players.delete(playerId);
    reply(ack, true);

    const targetSocket = io.sockets.sockets.get(playerId);
    if (targetSocket) {
      targetSocket.data.role = null;
      targetSocket.data.room = roomId;
      targetSocket.emit('lobby', lobbyView());
    }
    notice(`${player.name} was kicked from the lobby.`);
    broadcast();
  }

  function kickSpectator(socket, payload, ack) {
    if (!isHost(socket)) return reply(ack, false, 'Only the host can kick spectators.');
    if (game.phase !== 'lobby' && game.phase !== 'setup') {
      return reply(ack, false, 'You can only kick spectators before the round starts.');
    }

    const spectatorId = payload && payload.spectatorId;
    const spectator = game.spectators.get(spectatorId);
    if (!spectator) return reply(ack, false, 'That spectator is not in the lobby.');

    game.spectators.delete(spectatorId);
    reply(ack, true);

    const targetSocket = io.sockets.sockets.get(spectatorId);
    if (targetSocket) {
      targetSocket.data.role = null;
      targetSocket.data.room = roomId;
      targetSocket.emit('lobby', lobbyView());
    }
    notice(`${spectator.name} was kicked from the lobby.`);
    broadcast();
  }

  function start(socket, payload, ack) {
    if (!isHost(socket)) return reply(ack, false, 'Only the host can start the game.');
    if (game.phase !== 'lobby') return reply(ack, false, 'The game has already started.');
    if (game.players.size < MIN_PLAYERS) {
      return reply(ack, false, `At least ${MIN_PLAYERS} players are needed to start.`);
    }

    startSetup();
    reply(ack, true);
    broadcast();
  }

  function setImpostors(socket, payload, ack) {
    if (!isHost(socket)) return reply(ack, false, 'Only the host can change the role split.');
    if (game.phase !== 'lobby' && game.phase !== 'setup') {
      return reply(ack, false, 'The role split is locked once the round is under way.');
    }
    const impostors = Number(payload && payload.impostors);
    const max = maxImpostors(game.players.size);
    if (!Number.isInteger(impostors) || impostors < 1 || impostors > max) {
      return reply(ack, false, `Choose between 1 and ${max} impostors.`);
    }

    game.impostorChoice = impostors;
    reply(ack, true);
    broadcast();
  }

  function ready(socket, payload, ack) {
    if (!isHost(socket)) return reply(ack, false, 'Only the host can start the round.');
    if (game.phase !== 'setup') return reply(ack, false, 'The round is not in setup.');
    if (game.players.size < MIN_PLAYERS) {
      return reply(ack, false, `At least ${MIN_PLAYERS} players are needed.`);
    }

    const crewWord = cleanWord(payload && payload.crewWord);
    const impostorWord = cleanWord(payload && payload.impostorWord);
    if (!crewWord || !impostorWord) {
      return reply(ack, false, 'Both words must be 1–32 characters and include a letter or number.');
    }
    if (normalizeWord(crewWord) === normalizeWord(impostorWord)) {
      return reply(ack, false, 'The crew word and impostor word must be different.');
    }

    const timerSec = Number(payload && payload.timerSec);
    if (!Number.isInteger(timerSec) || timerSec < DISCUSSION_MIN || timerSec > DISCUSSION_MAX) {
      return reply(ack, false, `Choose a discussion timer between ${DISCUSSION_MIN} and ${DISCUSSION_MAX} seconds.`);
    }

    const voteSec = Number(payload && payload.voteSec);
    if (!Number.isInteger(voteSec) || voteSec < VOTE_MIN || voteSec > VOTE_MAX) {
      return reply(ack, false, `Choose a voting timer between ${VOTE_MIN} and ${VOTE_MAX} seconds.`);
    }

    const guessSec = Number(payload && payload.guessSec);
    if (!Number.isInteger(guessSec) || guessSec < GUESS_MIN || guessSec > GUESS_MAX) {
      return reply(ack, false, `Choose a guess timer between ${GUESS_MIN} and ${GUESS_MAX} seconds.`);
    }

    clearAllTimers();
    game.crewWord = crewWord;
    game.impostorWord = impostorWord;
    game.timerSec = timerSec;
    game.voteSec = voteSec;
    game.guessSec = guessSec;
    game.deadline = null;
    game.votes.clear();
    game.questionMarks.clear();
    game.voteLog = [];
    game.voteSeq = 0;
    game.votedOut = [];
    game.guesses.clear();
    game.outcome = null;
    game.reason = null;
    assignRoles();
    game.phase = 'clue';

    reply(ack, true);
    broadcast();
  }

  function playerClue(socket, payload, ack) {
    if (game.phase !== 'clue') return reply(ack, false, 'Clues are closed for this round.');
    const player = game.players.get(socket.id);
    if (!player) return reply(ack, false, 'You are not in this round.');
    if (player.clue) return reply(ack, false, 'You already locked in a clue.');
    const turn = nextCluePlayer();
    if (!turn || turn.id !== socket.id) return reply(ack, false, 'Wait for your turn to give a clue.');

    const clue = cleanClue(payload && payload.clue);
    if (!clue) {
      return reply(ack, false, 'Enter one word only. Use letters, numbers, hyphens or apostrophes.');
    }

    player.clue = clue;
    reply(ack, true);
    advanceClues();
  }

  function hostClue(socket, payload, ack) {
    if (!isHost(socket)) return reply(ack, false, 'Only the host can enter clues.');
    if (game.phase !== 'clue') return reply(ack, false, 'Clues are closed for this round.');

    const player = game.players.get(payload && payload.playerId);
    if (!player) return reply(ack, false, 'That player is not in this round.');
    if (!player.connected) return reply(ack, false, 'That player left the game.');
    if (player.clue) return reply(ack, false, 'That player already has a clue.');

    const clue = cleanClue(payload && payload.clue);
    if (!clue) {
      return reply(ack, false, 'Enter one word only. Use letters, numbers, hyphens or apostrophes.');
    }

    player.clue = clue;
    reply(ack, true);
    advanceClues();
  }

  function playerVote(socket, payload, ack) {
    if (game.phase !== 'voting') return reply(ack, false, 'Voting is not open.');
    const player = game.players.get(socket.id);
    if (!player) return reply(ack, false, 'You are not in this round.');

    const rawTargets = payload && payload.targetIds;
    if (!Array.isArray(rawTargets)) return reply(ack, false, 'Select who you think are the impostors.');

    const targets = Array.from(new Set(rawTargets));
    if (targets.length !== rawTargets.length) return reply(ack, false, 'Your vote contains a duplicate player.');
    const needed = impostorCount(game.players.size);
    if (targets.length > needed) {
      return reply(ack, false, `Select up to ${needed} player${needed === 1 ? '' : 's'}.`);
    }
    if (targets.includes(socket.id)) return reply(ack, false, 'You cannot vote for yourself.');
    if (targets.some((id) => !game.players.has(id))) {
      return reply(ack, false, 'One of those players is no longer in the lobby.');
    }

    const previous = game.votes.get(socket.id) || [];
    for (const targetId of previous) {
      if (targets.includes(targetId)) continue;
      game.voteSeq += 1;
      game.voteLog.push({ seq: game.voteSeq, targetId, delta: -1 });
    }
    for (const targetId of targets) {
      if (previous.includes(targetId)) continue;
      game.voteSeq += 1;
      game.voteLog.push({ seq: game.voteSeq, targetId, delta: 1 });
    }

    if (targets.length === 0) game.votes.delete(socket.id);
    else game.votes.set(socket.id, targets);
    reply(ack, true);
    advanceVotes();
  }

  function playerQuestionMark(socket, payload, ack) {
    if (game.phase !== 'discussion') {
      return reply(ack, false, 'Sus icons are only available during discussion.');
    }
    const player = game.players.get(socket.id);
    if (!player) return reply(ack, false, 'Only players can mark other players.');

    const targetId = payload && payload.targetId;
    if (typeof targetId !== 'string' || !game.players.has(targetId)) {
      return reply(ack, false, 'That player is not in this round.');
    }
    if (targetId === socket.id) return reply(ack, false, 'You cannot mark yourself.');

    let markerIds = game.questionMarks.get(targetId);
    if (markerIds && markerIds.has(socket.id)) {
      markerIds.delete(socket.id);
      if (markerIds.size === 0) game.questionMarks.delete(targetId);
    } else {
      if (!markerIds) {
        markerIds = new Set();
        game.questionMarks.set(targetId, markerIds);
      }
      markerIds.add(socket.id);
    }

    reply(ack, true);
    broadcast();
  }

  function endTimer(socket, payload, ack) {
    if (!isHost(socket)) return reply(ack, false, 'Only the host can end the timer.');
    if (game.phase !== 'discussion') return reply(ack, false, 'The discussion timer is not running.');

    reply(ack, true);
    startVoting();
  }

  function endVote(socket, payload, ack) {
    if (!isHost(socket)) return reply(ack, false, 'Only the host can close the vote.');
    if (game.phase !== 'voting') return reply(ack, false, 'Voting is not open.');

    reply(ack, true);
    resolveVotes();
  }

  function playerGuess(socket, payload, ack) {
    if (game.phase !== 'guess') return reply(ack, false, 'The guess phase is not open.');
    const hostGuessing = isHost(socket);
    const player = game.players.get(socket.id);
    if (!hostGuessing && !player) return reply(ack, false, 'You are not in this round.');
    if (!hostGuessing && player.role !== 'impostor') {
      return reply(ack, false, 'Only impostors can guess the crew word.');
    }
    if (game.guesses.size > 0) return reply(ack, false, 'The guess was already submitted.');

    const guess = cleanGuess(payload && payload.guess);
    if (!guess) return reply(ack, false, 'Enter the crew word you want to guess.');

    // The host can enter the guess for the impostors. Store it under an
    // impostor so the result screen shows it like any other guess.
    let guesserId = socket.id;
    if (hostGuessing) {
      const impostor = Array.from(game.players.values()).find((entry) => entry.role === 'impostor');
      if (!impostor) return reply(ack, false, 'There is no impostor to guess.');
      guesserId = impostor.id;
    }

    const correct = normalizeWord(guess) === normalizeWord(game.crewWord);
    game.guesses.set(guesserId, { text: guess, correct });
    reply(ack, true);
    startGuessReveal(correct ? 'impostors' : 'crew', correct ? 'guessed_word' : 'wrong_guess');
  }

  function backToLobby(socket, payload, ack) {
    if (!isHost(socket)) return reply(ack, false, 'Only the host can return to the lobby.');
    if (game.phase === 'lobby') {
      reply(ack, true);
      return;
    }

    resetToLobby();
    reply(ack, true);
    notice('The host returned everyone to the lobby.');
    broadcast();
  }

  function handleDisconnect(socket) {
    // The host owns the room controls. If they leave, free the seat and end
    // any round in progress, but let waiting players stay in the lobby.
    if (game.hostId === socket.id) {
      const hadGame = game.phase !== 'lobby';
      clearRoundData();
      game.hostId = null;
      game.hostName = null;
      game.impostorChoice = null;
      game.phase = 'lobby';
      notice(
        hadGame
          ? 'The host left, so the round ended. The lobby is open for a new host.'
          : 'The host left the lobby. The host seat is open.'
      );
      broadcast();
      return;
    }

    if (game.spectators.has(socket.id)) {
      game.spectators.delete(socket.id);
      broadcast();
      return;
    }

    if (!game.players.has(socket.id)) return;

    // Outside a running round, remove the player from the room completely.
    if (game.phase === 'lobby' || game.phase === 'setup') {
      game.players.delete(socket.id);
      broadcast();
      return;
    }

    // During a running round, keep the seat so they can rejoin with the same name.
    game.players.get(socket.id).connected = false;

    for (const [targetId, markerIds] of game.questionMarks.entries()) {
      markerIds.delete(socket.id);
      if (markerIds.size === 0) game.questionMarks.delete(targetId);
    }
    game.questionMarks.delete(socket.id);

    if (game.phase === 'clue') {
      advanceClues();
    } else if (game.phase === 'voting') {
      advanceVotes();
    } else if (game.phase === 'guess') {
      advanceGuess();
    } else {
      broadcast();
    }
  }

  function isEmpty() {
    if (game.hostId) return false;
    return connectedPlayers().length === 0 && connectedSpectators().length === 0;
  }

  return {
    id: roomId,
    touch,
    isInactive,
    lobbyView,
    summary,
    broadcast,
    autoJoin,
    joinPlayer,
    joinHost,
    joinSpectator,
    hostJoinPlayers,
    hostJoinSpectators,
    playerJoinSpectators,
    becomeHost,
    kick,
    kickSpectator,
    spectatorJoinPlayers,
    start,
    setImpostors,
    ready,
    playerClue,
    hostClue,
    playerVote,
    playerQuestionMark,
    endTimer,
    endVote,
    playerGuess,
    backToLobby,
    handleDisconnect,
    isEmpty,
    shutdown: clearAllTimers
  };
}

/* ------------------------------ socket events ------------------------------ */

function roomOf(socket) {
  return socket.data.room ? rooms.get(socket.data.room) || null : null;
}

function dropEmptyRoom(room) {
  if (!room) return;
  if (room.isEmpty()) {
    closeRoom(room, 'This room closed.');
  }
}

// Close a room and send everyone in it back to the landing page.
function closeRoom(room, message) {
  const id = room.id;
  room.shutdown();
  for (const socket of io.sockets.sockets.values()) {
    if (socket.data.room !== id) continue;
    socket.data.room = null;
    socket.data.role = null;
    socket.emit('room:closed', { message });
  }
  rooms.delete(id);
  broadcastRooms();
}

function closeInactiveRooms() {
  const now = Date.now();
  for (const room of Array.from(rooms.values())) {
    if (room.isEmpty()) {
      room.shutdown();
      rooms.delete(room.id);
      continue;
    }
    if (room.isInactive(now)) {
      closeRoom(room, 'This room closed because nothing happened in it for 20 minutes.');
    }
  }
}

function roomList() {
  const list = [];
  for (const room of rooms.values()) {
    if (room.isEmpty()) continue;
    list.push(room.summary());
  }
  list.sort((a, b) => Number(a.started) - Number(b.started) || a.id.localeCompare(b.id));
  return list;
}

// Send the room list to everyone who is still on the landing page.
function broadcastRooms() {
  const list = roomList();
  for (const socket of io.sockets.sockets.values()) {
    if (!socket.data.role) socket.emit('rooms', list);
  }
}

io.on('connection', (socket) => {
  socket.data.role = null;
  socket.data.room = null;
  socket.emit('rooms', roomList());

  // Make a new room with this person as a player. The room has no host yet.
  socket.on('host:create', (payload, ack) => {
    if (socket.data.role) return reply(ack, false, 'You are already in a room.');
    const name = cleanName(payload && payload.name);
    if (!name) return reply(ack, false, 'Enter a name that includes a letter or number.');
    const id = generateRoomId();
    const room = createRoom(id);
    rooms.set(id, room);
    socket.data.room = id;
    socket.data.role = null;
    room.joinPlayer(socket, { name }, ack);
  });

  // Click on a room in the active games list: join the room, or watch when
  // the round has already started.
  socket.on('room:join', (payload, ack) => {
    if (socket.data.role) return reply(ack, false, 'You already joined a room.');
    const id = payload && typeof payload.id === 'string' ? payload.id : '';
    const room = id ? rooms.get(id) : null;
    if (!room) return reply(ack, false, 'That room is no longer open. Pick another one.');
    socket.data.room = id;
    room.touch();
    room.autoJoin(socket, payload, ack);
  });

  // Leave the current room and go back to the landing page.
  socket.on('room:leave', (payload, ack) => {
    const room = roomOf(socket);
    if (room) {
      room.handleDisconnect(socket);
      socket.data.room = null;
      socket.data.role = null;
      dropEmptyRoom(room);
    }
    reply(ack, true);
  });

  socket.on('join:player', (payload, ack) => {
    if (socket.data.role && socket.data.role !== 'spectator') {
      return reply(ack, false, 'You already joined a room.');
    }
    const id = (payload && typeof payload.id === 'string' && payload.id) || socket.data.room;
    const room = id ? rooms.get(id) : null;
    if (!room) return reply(ack, false, 'That room is no longer open. Pick another one.');
    socket.data.room = id;
    room.touch();
    room.joinPlayer(socket, payload, ack);
  });

  socket.on('join:host', (payload, ack) => {
    if (socket.data.role) return reply(ack, false, 'You already joined a room.');
    const room = roomOf(socket);
    if (!room) return reply(ack, false, 'Join a room first.');
    room.touch();
    room.joinHost(socket, payload, ack);
  });

  const roomEvents = {
    'host:join-players': (room, socket, payload, ack) => room.hostJoinPlayers(socket, payload, ack),
    'host:join-spectators': (room, socket, payload, ack) => room.hostJoinSpectators(socket, payload, ack),
    'player:join-spectators': (room, socket, payload, ack) => room.playerJoinSpectators(socket, payload, ack),
    'player:become-host': (room, socket, payload, ack) => room.becomeHost(socket, payload, ack),
    'host:kick': (room, socket, payload, ack) => room.kick(socket, payload, ack),
    'host:kick-spectator': (room, socket, payload, ack) => room.kickSpectator(socket, payload, ack),
    'spectator:join-players': (room, socket, payload, ack) => room.spectatorJoinPlayers(socket, payload, ack),
    'host:start': (room, socket, payload, ack) => room.start(socket, payload, ack),
    'host:impostors': (room, socket, payload, ack) => room.setImpostors(socket, payload, ack),
    'host:ready': (room, socket, payload, ack) => room.ready(socket, payload, ack),
    'player:clue': (room, socket, payload, ack) => room.playerClue(socket, payload, ack),
    'host:clue': (room, socket, payload, ack) => room.hostClue(socket, payload, ack),
    'player:vote': (room, socket, payload, ack) => room.playerVote(socket, payload, ack),
    'player:question-mark': (room, socket, payload, ack) => room.playerQuestionMark(socket, payload, ack),
    'host:end-timer': (room, socket, payload, ack) => room.endTimer(socket, payload, ack),
    'host:end-vote': (room, socket, payload, ack) => room.endVote(socket, payload, ack),
    'player:guess': (room, socket, payload, ack) => room.playerGuess(socket, payload, ack),
    'host:lobby': (room, socket, payload, ack) => room.backToLobby(socket, payload, ack)
  };

  for (const [event, handler] of Object.entries(roomEvents)) {
    socket.on(event, (payload, ack) => {
      const room = roomOf(socket);
      if (!room) return reply(ack, false, 'You are not in a room.');
      room.touch();
      handler(room, socket, payload, ack);
    });
  }

  socket.on('disconnect', () => {
    const room = roomOf(socket);
    if (!room) return;
    room.handleDisconnect(socket);
    dropEmptyRoom(room);
  });
});

setInterval(closeInactiveRooms, INACTIVE_CHECK_MS).unref();

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Impostor game server is running on http://localhost:${PORT}`);
});
