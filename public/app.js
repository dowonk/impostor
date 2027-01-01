(() => {
  'use strict';

  const LOGO = `
    <svg class="brand-mark" viewBox="0 0 40 40" aria-hidden="true">
      <rect width="40" height="40" rx="12" fill="#ffc857"/>
      <g fill="#101627">
        <path d="M11.5 15 L13 6.5 C13.2 5.2 14.2 4.5 15.5 4.5 H24.5 C25.8 4.5 26.8 5.2 27 6.5 L28.5 15 Z"/>
        <rect x="4" y="14.5" width="32" height="4.5" rx="2.25"/>
        <rect x="3.5" y="22.8" width="4.5" height="2.2" rx="1.1"/>
        <rect x="32" y="22.8" width="4.5" height="2.2" rx="1.1"/>
        <rect x="7.5" y="21.5" width="11" height="7.5" rx="3.75"/>
        <rect x="21.5" y="21.5" width="11" height="7.5" rx="3.75"/>
        <rect x="17.2" y="22.8" width="5.6" height="2.2" rx="1.1"/>
        <path d="M9 37 C10.5 33.5 13.5 31.5 17.5 31.5 H22.5 C26.5 31.5 29.5 33.5 31 37 Z"/>
      </g>
      <path d="M12.7 11.6 H27.3" stroke="#ffc857" stroke-width="1.5" stroke-linecap="round" fill="none"/>
      <path d="M10.3 26.2l2.8-2.8M24.3 26.2l2.8-2.8" stroke="#ffc857" stroke-width="1.4" stroke-linecap="round" fill="none"/>
    </svg>`;

  const ICON = {
    crown: '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 18h18l1.1-10.5-6.1 3.8L12 4.5 8 11.3 1.9 7.5 3 18Z"/><path d="M5 21h14"/></svg>',
    door: '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M10 4H5v16h5M14 8l4 4-4 4M18 12H9"/></svg>',
    arrow: '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12h16M14 6l6 6-6 6"/></svg>',
    eye: '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M2.5 12s3.6-6.5 9.5-6.5 9.5 6.5 9.5 6.5-3.6 6.5-9.5 6.5S2.5 12 2.5 12Z"/><circle cx="12" cy="12" r="2.8"/></svg>'
  };

  let socket = null;
  let view = null;
  let lobbyInfo = null;
  let clockOffset = 0;
  let tickHandle = null;
  let voteOverlay = null;

  let hostDraft = {
    customCrew: '',
    customImpostor: '',
    timerSec: 600,
    voteSec: 180,
    guessSec: 60
  };
  let inputs = { clue: '', guess: '', name: '', home: '' };
  let landingBusy = false;
  let activeGames = [];

  let landingEl;
  let appEl;
  let appHeader;
  let appMain;
  let hostBar;
  let codeForm;
  let playerNameInput;
  let nameNote;
  let nameSubmit;
  let nameError;
  let activeGamesList;

  /* ------------------------------ helpers ------------------------------ */

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, (character) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    }[character]));
  }

  function hashName(name) {
    let hash = 0;
    for (let i = 0; i < name.length; i += 1) {
      hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
    }
    return hash;
  }

  function avatarClass(name) {
    return `av-${hashName(String(name || '?')) % 6}`;
  }

  function initials(name) {
    const parts = String(name || '?').trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0) return '?';
    const first = Array.from(parts[0])[0] || '?';
    if (parts.length === 1) {
      const letters = Array.from(parts[0]);
      return (letters[0] + (letters[1] || '')).toUpperCase();
    }
    const last = Array.from(parts[parts.length - 1])[0] || '';
    return (first + last).toUpperCase();
  }

  function formatTime(totalSeconds) {
    const safe = Math.max(0, Math.round(Number(totalSeconds) || 0));
    const minutes = Math.floor(safe / 60);
    const seconds = safe % 60;
    return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  }

  function plural(count, singular, pluralForm) {
    return count === 1 ? singular : pluralForm;
  }

  function selfPlayer() {
    return view && view.you.role === 'player'
      ? view.players.find((player) => player.id === view.you.id)
      : null;
  }

  /* ------------------------------ toast & ack ------------------------------ */

  function showToast() {
    // Toasts are disabled.
  }

  function emitAck(event, payload, callback) {
    if (!socket || !socket.connected) {
      callback({ ok: false, error: 'You are offline. Reconnecting…' });
      return;
    }
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      callback({ ok: false, error: 'The server took too long to answer. Try again.' });
    }, 6000);

    socket.emit(event, payload, (response) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      callback(response && typeof response === 'object'
        ? response
        : { ok: false, error: 'Something went wrong. Try again.' });
    });
  }

  /* ------------------------------ landing ------------------------------ */

  function updateLanding() {
    renderActiveGames();
    syncLandingControls();
  }

  function renderActiveGames() {
    if (!activeGamesList) return;
    if (!activeGames.length) {
      activeGamesList.innerHTML = '<p class="section-sub">No active games</p>';
      return;
    }
    const items = activeGames.map((room) => {
      const title = room.hostName ? `${esc(room.hostName)}'s room` : 'Open room';
      const players = `${room.playerCount} ${plural(room.playerCount, 'player', 'players')}`;
      const status = room.started ? 'In progress · watch' : 'Lobby';
      return `<button type="button" class="game-item" data-action="open-room" data-room="${esc(room.id)}">
        <strong class="game-title">${title}</strong>
        <span class="game-meta">${players}</span>
        <span class="game-status">${status}</span>
      </button>`;
    }).join('');
    activeGamesList.innerHTML = `<p class="section-sub">Click a room to join or create a room</p><div class="game-list">${items}</div>`;
  }

  function syncLandingControls() {
    if (!codeForm) return;
    const connected = Boolean(socket && socket.connected);
    nameSubmit.disabled = !connected || landingBusy;
    let note = '';
    if (!connected) note = 'Connecting…';
    nameNote.hidden = !note;
    if (note) nameNote.textContent = note;
  }

  function joinRoom(roomId) {
    nameError.textContent = '';
    if (!inputs.home.trim()) {
      nameError.textContent = 'Enter your name first.';
      if (playerNameInput) playerNameInput.focus();
      return;
    }
    if (!socket || !socket.connected) {
      nameError.textContent = 'Still connecting. Try again in a moment.';
      return;
    }
    if (landingBusy) return;
    landingBusy = true;
    syncLandingControls();
    emitAck('room:join', { id: roomId, name: inputs.home.trim() }, (response) => {
      landingBusy = false;
      if (!response.ok) nameError.textContent = response.error || 'Could not join that room.';
      syncLandingControls();
    });
  }

  function handleCreateRoom() {
    nameError.textContent = '';

    if (!inputs.home.trim()) {
      nameError.textContent = 'Enter your name first.';
      if (playerNameInput) playerNameInput.focus();
      return;
    }
    if (!socket || !socket.connected) {
      nameError.textContent = 'Still connecting. Try again in a moment.';
      return;
    }
    if (landingBusy) return;

    landingBusy = true;
    syncLandingControls();
    emitAck('host:create', { name: inputs.home.trim() }, (response) => {
      landingBusy = false;
      if (!response.ok) nameError.textContent = response.error || 'Could not make a new room.';
      syncLandingControls();
    });
  }

  function handleJoinSubmit(event) {
    event.preventDefault();
    handleCreateRoom();
  }

  function bindLanding() {
    codeForm.addEventListener('submit', handleJoinSubmit);
    nameSubmit.addEventListener('click', handleCreateRoom);

    playerNameInput.addEventListener('input', () => {
      inputs.home = playerNameInput.value;
      nameError.textContent = '';
    });

    activeGamesList.addEventListener('click', (event) => {
      const button = event.target.closest && event.target.closest('[data-action="open-room"]');
      if (!button) return;
      joinRoom(button.dataset.room);
    });
  }

  function showLanding() {
    landingEl.hidden = false;
    appEl.hidden = true;
    hostBar.hidden = true;
    hostBar.innerHTML = '';
    document.body.classList.remove('has-hostbar');
    clearVoteOverlay();
    stopTicker();
    updateLanding();
  }

  function showApp() {
    landingEl.hidden = true;
    appEl.hidden = false;
  }

  /* ------------------------------ state intake ------------------------------ */

  function applyLobby(info) {
    view = null;
    hostBar.hidden = true;
    hostBar.innerHTML = '';
    document.body.classList.remove('has-hostbar');
    showLanding();
  }

  function initSetupDraft(state) {
    hostDraft = {
      customCrew: '',
      customImpostor: '',
      timerSec: 600,
      voteSec: 180,
      guessSec: 60
    };
  }

  function applyState(next) {
    const previous = view;
    const phaseChanged = !previous || previous.roundId !== next.roundId || previous.phase !== next.phase;
    const previousTurnId = previous && previous.clueTurn ? previous.clueTurn.id : null;
    const nextTurnId = next.clueTurn ? next.clueTurn.id : null;

    view = next;
    lobbyInfo = null;
    clockOffset = next.serverNow - Date.now();

    if (phaseChanged) {
      if (next.phase === 'setup') initSetupDraft(next);
      if (next.phase === 'clue') inputs.clue = '';
      if (next.phase === 'guess') inputs.guess = '';
    }
    if (next.phase === 'clue' && previousTurnId !== nextTurnId) inputs.clue = '';

    showApp();
    render({ resetScroll: phaseChanged });

    const votingEnded = Boolean(previous)
      && previous.roundId === next.roundId
      && previous.phase === 'voting'
      && next.phase === 'reveal';
    const guessEntered = Boolean(previous)
      && previous.roundId === next.roundId
      && previous.phase === 'guess'
      && next.phase === 'guessReveal';

    if (votingEnded) {
      startVoteOverlay(voteResultItems(next), next.roundId);
    } else if (guessEntered) {
      startGuessOverlay(next);
    } else if (voteOverlay && (voteOverlay.roundId !== next.roundId || (next.phase !== 'reveal' && next.phase !== 'guess' && next.phase !== 'guessReveal' && next.phase !== 'results'))) {
      clearVoteOverlay();
    }
  }

  /* ------------------------------ vote result overlay ------------------------------ */

  function voteResultItems(state) {
    if (state.phase === 'reveal' || state.phase === 'guess') {
      const byId = new Map((state.players || []).map((player) => [player.id, player]));
      return (state.voteCounts || [])
        .filter((entry) => {
          const player = byId.get(entry.id);
          return player && player.isVotedOut;
        })
        .map((entry) => ({
          id: entry.id,
          name: entry.name,
          count: entry.count,
          role: byId.get(entry.id).role === 'impostor' ? 'impostor' : 'crew'
        }));
    }
    if (state.phase === 'results' && state.reveal) {
      const counts = new Map((state.reveal.voteCounts || []).map((entry) => [entry.id, entry.count]));
      return (state.reveal.roles || [])
        .filter((player) => player.isVotedOut)
        .map((player) => ({
          id: player.id,
          name: player.name,
          count: counts.get(player.id) || 0,
          role: player.role === 'impostor' ? 'impostor' : 'crew'
        }));
    }
    return [];
  }

  function positionVoteOverlay() {
    if (!voteOverlay || !appMain) return;
    const panel = appMain.querySelector(voteOverlay.panelSelector);
    if (!panel) return;
    const rect = panel.getBoundingClientRect();
    voteOverlay.el.style.top = `${Math.round(rect.top)}px`;
    voteOverlay.el.style.left = `${Math.round(rect.left)}px`;
    voteOverlay.el.style.width = `${Math.round(rect.width)}px`;
    voteOverlay.el.style.height = `${Math.round(rect.height)}px`;
  }

  function clearVoteOverlay() {
    if (!voteOverlay) return;
    voteOverlay.timers.forEach((timer) => clearTimeout(timer));
    window.removeEventListener('resize', positionVoteOverlay);
    window.removeEventListener('scroll', positionVoteOverlay, true);
    if (voteOverlay.el && voteOverlay.el.parentNode) {
      voteOverlay.el.parentNode.removeChild(voteOverlay.el);
    }
    voteOverlay = null;
  }

  function startOverlay(steps, roundId, panelSelector) {
    clearVoteOverlay();
    if (!steps || !steps.length) return;

    const el = document.createElement('div');
    el.className = 'vote-overlay';
    el.setAttribute('role', 'status');
    el.setAttribute('aria-live', 'polite');
    el.innerHTML = '<div class="vote-overlay-inner"><p class="vote-overlay-text" data-vote-overlay-text></p></div>';
    document.body.appendChild(el);

    voteOverlay = { steps, index: 0, roundId, panelSelector, el, timers: [] };
    window.addEventListener('resize', positionVoteOverlay);
    window.addEventListener('scroll', positionVoteOverlay, true);
    positionVoteOverlay();
    showVoteOverlayStep();
  }

  // Each voted-out player gets two steps: the vote count, then the role.
  function startVoteOverlay(items, roundId) {
    if (!items || !items.length) return;
    const steps = [];
    items.forEach((item) => {
      steps.push({
        className: 'overlay-votes',
        text: `${item.name} was voted out with ${item.count} ${plural(item.count, 'vote', 'votes')}`
      });
      steps.push(item.role === 'impostor'
        ? { className: 'overlay-impostor', text: `${item.name} was Impostor!` }
        : { className: 'overlay-crew', text: `${item.name} was Crew!` });
    });
    startOverlay(steps, roundId, '.roster-panel, .result-roster');
  }

  // Guess result: the guess, the question, then the correct word. All red.
  function startGuessOverlay(state) {
    const data = state.guessReveal;
    if (!data) return;
    startOverlay([
      { className: 'overlay-impostor', text: `Impostors guessed ${data.guess}` },
      { className: 'overlay-impostor', text: 'The correct answer was...' },
      { className: 'overlay-impostor', text: data.crewWord }
    ], state.roundId, '.guess-panel');
  }

  function showVoteOverlayStep() {
    if (!voteOverlay) return;
    const { steps, index, el } = voteOverlay;
    const step = steps[index];
    const textEl = el.querySelector('[data-vote-overlay-text]');

    el.classList.remove('overlay-votes', 'overlay-crew', 'overlay-impostor');
    el.classList.add(step.className);
    textEl.textContent = step.text;

    textEl.classList.remove('is-entering');
    void textEl.offsetWidth;
    textEl.classList.add('is-entering');

    const delay = 3000;
    voteOverlay.timers.push(setTimeout(() => {
      if (!voteOverlay) return;
      if (voteOverlay.index + 1 < voteOverlay.steps.length) {
        voteOverlay.index += 1;
        showVoteOverlayStep();
      } else {
        clearVoteOverlay();
      }
    }, delay));
  }

  /* ------------------------------ render shell ------------------------------ */

  function stopTicker() {
    if (tickHandle) {
      clearInterval(tickHandle);
      tickHandle = null;
    }
  }

  function setSetupError(message) {
    const errorEl = document.getElementById('setupError');
    if (errorEl) errorEl.textContent = message;
  }

  function clearInlineError(id) {
    const el = document.getElementById(id);
    if (el) el.textContent = '';
  }

  function render(options = {}) {
    if (!view) return;

    const active = document.activeElement;
    const focusId = active && active.id ? active.id : null;
    let selectionStart = null;
    let selectionEnd = null;
    if (focusId) {
      try {
        selectionStart = active.selectionStart;
        selectionEnd = active.selectionEnd;
      } catch (error) {
        selectionStart = null;
      }
    }

    const pageY = window.scrollY;
    const scrollPositions = {};
    document.querySelectorAll('[data-scroll]').forEach((el) => {
      scrollPositions[el.dataset.scroll] = el.scrollTop;
    });

    appHeader.innerHTML = renderHeader();

    let spectatorMarkup = null;
    if (view.you.role === 'spectator') {
      if (['clue', 'discussion', 'voting', 'reveal', 'guess', 'guessReveal'].includes(view.phase)) spectatorMarkup = renderSpectatorGame();
      else if (view.phase === 'results') spectatorMarkup = renderResults();
      else spectatorMarkup = renderSpectatorLobby();
    }

    if (spectatorMarkup !== null) {
      appMain.innerHTML = spectatorMarkup;
    } else switch (view.phase) {
      case 'lobby':
        appMain.innerHTML = renderLobby();
        break;
      case 'setup':
        appMain.innerHTML = renderSetup();
        break;
      case 'clue':
      case 'discussion':
      case 'voting':
      case 'reveal':
      case 'guess':
      case 'guessReveal':
        appMain.innerHTML = renderGame();
        break;
      case 'results':
        appMain.innerHTML = renderResults();
        break;
      default:
        appMain.innerHTML = '';
    }
    appMain.dataset.phase = view.phase;

    renderHostBar();
    startTicker();

    positionVoteOverlay();

    if (options.resetScroll) {
      window.scrollTo(0, 0);
    } else {
      window.scrollTo(0, pageY);
      document.querySelectorAll('[data-scroll]').forEach((el) => {
        if (Object.prototype.hasOwnProperty.call(scrollPositions, el.dataset.scroll)) {
          el.scrollTop = scrollPositions[el.dataset.scroll];
        }
      });
    }

    if (focusId) {
      const el = document.getElementById(focusId);
      if (el && !el.disabled) {
        el.focus({ preventScroll: true });
        if (selectionStart !== null) {
          try {
            el.setSelectionRange(selectionStart, selectionEnd);
          } catch (error) {
            // Checkboxes and number inputs do not support text selection.
          }
        }
      }
    }
  }

  function renderHeader() {
    return `
      <div class="app-header-inner">
        <div class="brand brand-small" aria-label="Impostor">
          ${LOGO}
          <span class="brand-text">IMPOSTOR</span>
        </div>
      </div>`;
  }

  function renderHostBar() {
    hostBar.hidden = true;
    hostBar.innerHTML = '';
    document.body.classList.remove('has-hostbar');
  }

  function renderHostListLobbyButton() {
    const phases = ['clue', 'discussion', 'voting', 'guess', 'results'];
    if (!view || view.you.role !== 'host' || !phases.includes(view.phase)) return '';
    return `
      <div class="host-list-action">
        <button type="button" class="btn btn-outline btn-lobby-width" data-action="back-lobby">${ICON.door} Back to lobby</button>
      </div>`;
  }

  /* ------------------------------ lobby view ------------------------------ */

  function renderLobby() {
    if (view.hostName) return renderSetup();
    const count = view.playerCount;

    return `
      <div class="page-grid waiting-layout">
        <section class="panel waiting-panel">
          <div class="orbit" aria-hidden="true">
            <div class="orbit-core">${ICON.eye}</div>
            <span class="orbit-dot d1"></span>
            <span class="orbit-dot d2"></span>
            <span class="orbit-dot d3"></span>
          </div>
          <p class="kicker">Setup</p>
          <h2>Waiting for a host.</h2>
          <button type="button" class="btn btn-primary btn-lobby-width spaced-top" data-action="become-host">${ICON.crown} Join Host</button>
        </section>

        <aside class="side-stack">
          ${renderSetupRoster()}
          <button type="button" class="btn btn-outline btn-lobby-width" data-action="go-home">Go to Homepage</button>
        </aside>
      </div>`;
  }

  /* ------------------------------ setup view ------------------------------ */

  function renderSetupRoster() {
    const isHost = view.you.role === 'host';
    const rows = view.players.map((player) => {
      return `
      <div class="roster-row">
        <span class="avatar avatar-sm ${avatarClass(player.name)}">${esc(initials(player.name))}</span>
        <span class="roster-name"><strong>${esc(player.name)}</strong>${player.connected === false ? ' <span class="out-tag">left</span>' : ''}</span>
        ${isHost ? `<button type="button" class="btn-kick" data-action="kick-player" data-id="${esc(player.id)}">Kick</button>` : ''}
      </div>`;
    }).join('');

    return renderLobbyRoster(rows);
  }

  function renderLobbyRoster(rows, playersAction = 'join-players') {
    const isHost = view.you.role === 'host';
    const role = view.you.role;
    const spectators = view.spectators || [];
    const names = spectators.map((spectator) => esc(spectator.name)).join(', ');
    const buttons = [];
    if (isHost || role === 'spectator') {
      buttons.push(`<button type="button" class="btn btn-outline btn-lobby-width" data-action="${playersAction}">Join Players</button>`);
    }
    if (role === 'host' || role === 'player') {
      buttons.push('<button type="button" class="btn btn-outline btn-lobby-width" data-action="join-spectators">Join Spectators</button>');
    }

    return `
      <section class="panel roster-panel">
        <div class="panel-head">
          <div class="roster-head"><p class="kicker">Players</p><span class="count-badge">${view.playerCount}</span></div>
        </div>
        <div class="roster-list">${rows}</div>
        <p class="spectator-line">Spectators: ${names || 'none'}</p>
        ${buttons.length ? `<div class="roster-actions">${buttons.join('')}</div>` : ''}
      </section>`;
  }

  function renderSetup() {
    if (view.you.role !== 'host') return renderSetupWaiting();
    return renderSetupHost();
  }

  function renderSetupWaiting() {
    return `
      <div class="page-grid waiting-layout">
        <section class="panel waiting-panel">
          <div class="orbit" aria-hidden="true">
            <div class="orbit-core">${ICON.eye}</div>
            <span class="orbit-dot d1"></span>
            <span class="orbit-dot d2"></span>
            <span class="orbit-dot d3"></span>
          </div>
          <p class="kicker">Host</p>
          <h2 class="name-heading"><svg class="crown-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 18h18l1.1-10.5-6.1 3.8L12 4.5 8 11.3 1.9 7.5 3 18Z"/><path d="M5 21h14"/></svg><strong>${esc(view.hostName)}</strong></h2>
        </section>

        <aside class="side-stack">
          ${renderSetupRoster()}
          <button type="button" class="btn btn-outline btn-lobby-width" data-action="go-home">Go to Homepage</button>
        </aside>
      </div>`;
  }

  function renderSetupHost() {
    const timerValue = Number(hostDraft.timerSec);
    const timerPreview = Number.isFinite(timerValue) && timerValue > 0
      ? formatTime(Math.min(Math.round(timerValue), 1200))
      : '--:--';
    const timerSliderValue = Number.isFinite(timerValue)
      ? Math.min(1200, Math.max(180, Math.round(timerValue)))
      : 600;
    const voteValue = Number(hostDraft.voteSec);
    const votePreview = Number.isFinite(voteValue) && voteValue > 0
      ? formatTime(Math.min(Math.round(voteValue), 300))
      : '--:--';
    const voteSliderValue = Number.isFinite(voteValue)
      ? Math.min(300, Math.max(60, Math.round(voteValue)))
      : 180;
    const guessValue = Number(hostDraft.guessSec);
    const guessPreview = Number.isFinite(guessValue) && guessValue > 0
      ? formatTime(Math.min(Math.round(guessValue), 300))
      : '--:--';
    const guessSliderValue = Number.isFinite(guessValue)
      ? Math.min(300, Math.max(30, Math.round(guessValue)))
      : 60;

    const sourceMarkup = `<div class="custom-words">
          <div class="field">
            <label for="customCrew"><span class="label-dot crew" aria-hidden="true"></span>Crew word</label>
            <input id="customCrew" type="text" maxlength="32" autocomplete="off" spellcheck="false" value="${esc(hostDraft.customCrew)}">
          </div>
          <div class="swap-mark" aria-hidden="true">vs</div>
          <div class="field">
            <label for="customImpostor"><span class="label-dot imp" aria-hidden="true"></span>Impostor word</label>
            <input id="customImpostor" type="text" maxlength="32" autocomplete="off" spellcheck="false" value="${esc(hostDraft.customImpostor)}">
          </div>
        </div>`;

    return `
      <div class="page-grid setup-layout">
        <form id="setupForm" class="panel setup-main" novalidate>
          <div class="setup-head">
            <div>
              <p class="kicker">Round Setup</p>
            </div>
          </div>

          <div class="setup-source">
            ${sourceMarkup}
          </div>

          ${renderSetupSplitBox()}

          <div class="timer-row">
            <div class="timer-section">
              <div class="timer-head">
                <p class="kicker">Discussion timer</p>
                <div class="timer-preview" id="timerPreview">${timerPreview}</div>
              </div>
              <div class="timer-slider">
                <input id="timerSlider" type="range" min="180" max="1200" step="30" value="${timerSliderValue}" aria-label="Discussion timer in seconds">
              </div>
            </div>

            <div class="timer-section">
              <div class="timer-head">
                <p class="kicker">Vote Timer</p>
                <div class="timer-preview" id="votePreview">${votePreview}</div>
              </div>
              <div class="timer-slider">
                <input id="voteSlider" type="range" min="60" max="300" step="30" value="${voteSliderValue}" aria-label="Vote Timer in seconds">
              </div>
            </div>

            <div class="timer-section">
              <div class="timer-head">
                <p class="kicker">Guess timer</p>
                <div class="timer-preview" id="guessPreview">${guessPreview}</div>
              </div>
              <div class="timer-slider">
                <input id="guessSlider" type="range" min="30" max="300" step="30" value="${guessSliderValue}" aria-label="Guess timer in seconds">
              </div>
            </div>
          </div>

          <p id="setupError" class="form-error" role="alert"></p>

          <button type="submit" class="btn btn-primary btn-xl btn-lobby-width">Start Game ${ICON.arrow}</button>
        </form>

        <aside class="side-stack">
          ${renderSetupRoster()}
          <button type="button" class="btn btn-outline btn-lobby-width" data-action="go-home">Go to Homepage</button>
        </aside>
      </div>`;
  }


  function renderSetupSplitBox() {
    const count = view.playerCount;
    const maxImpostors = Math.max(1, count - 1);
    const wanted = view.impostorCount == null ? 1 : view.impostorCount;
    const impostors = Math.min(wanted, maxImpostors);
    return `
      <div class="timer-section impostor-setting">
        <div class="timer-head">
          <p class="kicker" id="impostorCountLabel">${impostors} impostors</p>
        </div>
        <div class="timer-slider">
          <input id="impostorSlider" type="range" min="1" max="${maxImpostors}" step="1" value="${impostors}" aria-label="Number of impostors">
        </div>
      </div>`;
  }

  /* ------------------------------ round views ------------------------------ */

  function renderGame() {
    const isHost = view.you.role === 'host';
    let actionMarkup = '';

    switch (view.phase) {
      case 'clue':
        actionMarkup = isHost ? renderHostClueAction() : renderClueAction();
        break;
      case 'discussion':
        actionMarkup = renderDiscussionAction();
        break;
      case 'voting':
        actionMarkup = isHost ? renderHostVotingAction() : renderVotingAction();
        break;
      case 'reveal':
        actionMarkup = renderRevealAction();
        break;
      case 'guess':
        actionMarkup = isHost ? renderHostGuessAction() : renderGuessAction();
        break;
      case 'guessReveal':
        actionMarkup = renderGuessRevealAction();
        break;
      default:
        actionMarkup = '';
    }

    return `
      <div class="game-main">
        ${renderWordCard()}
        ${actionMarkup}
        ${renderTablePanel()}
      </div>`;
  }

  function renderSpectatorLobby() {
    const count = view.playerCount;
    const host = view.hostName;
    const rows = view.players.map((player) => {
      return `
      <div class="roster-row">
        <span class="avatar avatar-sm ${avatarClass(player.name)}">${esc(initials(player.name))}</span>
        <span class="roster-name"><strong>${esc(player.name)}</strong>${player.connected === false ? ' <span class="out-tag">left</span>' : ''}</span>
      </div>`;
    }).join('');

    return `
      <div class="spectator-lobby">
        <div class="page-grid waiting-layout">
          <section class="panel waiting-panel">
            <div class="orbit" aria-hidden="true">
              <div class="orbit-core">${ICON.eye}</div>
              <span class="orbit-dot d1"></span>
              <span class="orbit-dot d2"></span>
              <span class="orbit-dot d3"></span>
            </div>
            <p class="kicker">${host ? 'Host' : 'Setup'}</p>
            ${host ? `<h2 class="name-heading"><svg class="crown-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 18h18l1.1-10.5-6.1 3.8L12 4.5 8 11.3 1.9 7.5 3 18Z"/><path d="M5 21h14"/></svg><strong>${esc(host)}</strong></h2>` : `<h2>Waiting for a host.</h2>
            <button type="button" class="btn btn-primary btn-lobby-width spaced-top" data-action="become-host">${ICON.crown} Join Host</button>`}
          </section>

          <aside class="side-stack">
            ${renderLobbyRoster(rows, 'spectator-join-players')}
          </aside>
        </div>

        <button type="button" class="btn btn-outline btn-lobby-width spaced-top" data-action="go-home">Go to Homepage</button>
      </div>`;
  }

  function renderSpectatorGame() {
    const total = view.playerCount;
    let actionMarkup = '';

    if (view.phase === 'clue') {
      actionMarkup = `
        <section class="panel action-panel">
          <p class="kicker">Entering Clues</p>
          <h3 class="name-heading">${view.clueTurn ? `Waiting for <strong>${esc(view.clueTurn.name)}</strong> to give a clue` : 'Every clue is in. Starting the timer…'}</h3>
        </section>`;
    } else if (view.phase === 'discussion') {
      actionMarkup = `
        <section class="panel action-panel timer-panel">
          ${renderTimerBlock()}
          <p class="kicker">Spectating</p>
        </section>`;
    } else if (view.phase === 'voting') {
      actionMarkup = `
        <section class="panel action-panel vote-action timer-panel">
          ${renderTimerBlock('Voting ends in')}
        </section>`;
    } else if (view.phase === 'reveal') {
      actionMarkup = renderRevealAction();
    } else if (view.phase === 'guess') {
      actionMarkup = `
        <section class="panel action-panel guess-panel">
          ${renderTimerBlock('Guess ends in')}
          <p class="kicker">Spectating · impostor guess</p>
          <h3>Impostors are guessing.</h3>
          ${renderGuessProgressPanel()}
        </section>`;
    } else if (view.phase === 'guessReveal') {
      actionMarkup = `
        <section class="panel action-panel guess-panel">
          <p class="kicker">Spectating · impostor guess</p>
          <h3>Checking the guess…</h3>
        </section>`;
    }

    return `
      <div class="game-main">
        ${actionMarkup}
        ${renderTablePanel()}
      </div>`;
  }

  function renderWordCard() {
    if (view.you.role === 'host') {
      const words = view.words || { crew: '—', impostor: '—' };
      return `
        <section class="word-card host-word-card">
          <div class="word-top">
            <span class="kicker">You are the Host</span>
          </div>
          <div class="host-pair">
            <div class="host-word crew"><span>CREW WORD</span><strong>${esc(words.crew)}</strong></div>
            <div class="host-word imp"><span>IMPOSTOR WORD</span><strong>${esc(words.impostor)}</strong></div>
          </div>
        </section>`;
    }

    return `
      <section class="word-card player-word-card">
        <div class="word-top">
          <span class="kicker">Your Word</span>
        </div>
        <div class="word-big">${esc(view.you.word || '')}</div>
      </section>`;
  }

  function renderVoterRows(names) {
    const rows = [];
    for (let i = 0; i < names.length; i += 3) {
      const row = names.slice(i, i + 3).map((name) => `<span class="vote-target">${esc(name)}</span>`).join('');
      rows.push(`<div class="roster-voter-row">${row}</div>`);
    }
    return rows.join('');
  }

  function renderTablePanel() {
    const voteTally = new Map((view.voteCounts || []).map((entry) => [entry.id, entry.count]));
    const suspectsOut = Math.max(1, view.impostorCount || 1);
    const topVotedIds = new Set(
      (view.voteCounts || []).filter((entry) => entry.count > 0).slice(0, suspectsOut).map((entry) => entry.id)
    );
    const panelPlayers = view.players;
    const isVoter = view.phase === 'voting' && view.you.role === 'player';
    const me = isVoter ? selfPlayer() : null;
    const picks = new Set((me && me.votedFor) || []);
    const votersByTarget = new Map();
    for (const voter of view.players) {
      for (const targetId of voter.votedFor || []) {
        if (!votersByTarget.has(targetId)) votersByTarget.set(targetId, []);
        votersByTarget.get(targetId).push(voter.name);
      }
    }
    const rows = panelPlayers.map((player) => {
      const tally = voteTally.get(player.id) || 0;
      const isLeader = topVotedIds.has(player.id);
      const tallyMarkup = '';
      const isYou = view.you.role === 'player' && player.id === view.you.id;
      const isTurn = view.phase === 'clue' && view.clueTurn && player.id === view.clueTurn.id;
      const canVote = isVoter && !isYou;
      const isPicked = canVote && picks.has(player.id);
      const voteRowAttrs = canVote ? ` data-vote data-id="${esc(player.id)}"` : '';
      let clueMarkup;
      if (player.clue) clueMarkup = `<span class="clue-chip">${esc(player.clue)}</span>`;
      else if (isTurn) clueMarkup = '<span class="clue-pending">Entering clue...</span>';
      else if (view.phase === 'clue') clueMarkup = '<span class="clue-pending">Waiting…</span>';
      else clueMarkup = '<span class="clue-pending">No clue</span>';

      const showVoterList = view.phase === 'voting' || view.phase === 'reveal' || view.phase === 'guess';
      const votersMarkup = showVoterList
        ? `<div class="roster-voters"><span class="vote-total ${isLeader ? 'is-out' : ''}">${tally}</span><div class="roster-voter-names">${renderVoterRows(votersByTarget.get(player.id) || [])}</div></div>`
        : '';

      return `
        <div class="roster-row roster-row-game ${isYou ? 'is-you' : ''} ${player.isVotedOut ? 'is-out' : ''} ${isTurn ? 'is-turn' : ''} ${player.role ? `role-row-${player.role}` : ''} ${canVote ? 'is-votable' : ''} ${isPicked ? 'is-picked' : ''}"${voteRowAttrs}>
          <div class="roster-tags">
            ${player.role ? `<span class="role-tag role-${player.role}">${player.role === 'crew' ? 'CREW' : 'IMPOSTOR'}</span>` : ''}
          </div>
          <div class="roster-main">
            <div class="roster-line">
              <span class="roster-name">
                <strong>${esc(player.name)}</strong>
                ${tallyMarkup}
                ${player.connected === false ? '<span class="out-tag">left</span>' : ''}
              </span>
              <span class="roster-clue">${clueMarkup}</span>
            </div>
          </div>
          ${votersMarkup}
        </div>`;
    }).join('');

    return `
      <section class="panel roster-panel">
        <div class="panel-head">
          <div class="roster-head roster-head-game"><span class="roster-side"><p class="kicker">Crew</p><span class="count-badge crew-badge">${view.crewCount != null ? view.crewCount : view.playerCount}</span></span>${view.impostorCount != null ? `<span class="roster-side"><p class="kicker">Impostors</p><span class="count-badge impostor-badge">${view.impostorCount}</span></span>` : ''}</div>
          ${isVoter ? `<p class="section-sub vote-progress">${picks.size}/${view.you.votesAllowed} voted</p>` : ''}
        </div>
        <div class="roster-list">${rows}</div>
      </section>
      ${renderHostListLobbyButton()}`;
  }

  function renderClueAction() {
    const player = view.you;

    if (player.isClueTurn && !player.clue) {
      return `
        <section class="panel action-panel">
          <p class="kicker">Entering Clues</p>
          <h3>Enter a clue</h3>
          <form id="clueForm" novalidate>
            <div class="inline-field">
              <input id="clueInput" type="text" maxlength="24" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="Your one-word clue" value="${esc(inputs.clue)}">
              <button type="submit" class="btn btn-primary">Enter</button>
            </div>
            <p id="clueError" class="form-error" role="alert"></p>
          </form>
          <p class="fine-print">The host can also type this clue for you.</p>
        </section>`;
    }

    return `
      <section class="panel action-panel">
        <p class="kicker">Entering Clues</p>
        <h3 class="name-heading">${view.clueTurn ? `Waiting for <strong>${esc(view.clueTurn.name)}</strong> to give a clue` : 'Every clue is in. Starting the timer…'}</h3>
      </section>`;
  }

  function renderHostClueAction() {
    const turn = view.clueTurn;

    const formMarkup = turn
      ? `
        <p class="kicker">Entering Clues</p>
        <h3 class="name-heading">Wait for <strong>${esc(turn.name)}</strong> to give a clue or enter it for them</h3>
        <form id="hostClueForm" novalidate>
          <div class="inline-field">
            <input id="hostClueInput" type="text" maxlength="24" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="One-word clue for ${esc(turn.name)}" value="${esc(inputs.clue)}">
            <button type="submit" class="btn btn-primary">Enter</button>
          </div>
          <p id="hostClueError" class="form-error" role="alert"></p>
        </form>`
      : `
        <p class="kicker">Entering Clues</p>
        <h3>Every clue is in. Starting the timer…</h3>`;

    return `
      <section class="panel action-panel">
        ${formMarkup}
      </section>`;
  }

  function renderTimerBlock(kicker = 'Discussion ends in') {
    return `
      <div class="timer-big" data-timer>
        <span class="timer-kicker">${kicker}</span>
        <div class="timer-digits" data-timer-digits>${formatTime(Math.ceil(Math.max(0, view.deadline - (Date.now() + clockOffset)) / 1000))}</div>
      </div>`;
  }

  function renderDiscussionAction() {
    const isHost = view.you.role === 'host';
    return `
      <section class="panel action-panel timer-panel">
        ${renderTimerBlock()}
        ${isHost ? `<div class="host-end-vote">
          <button type="button" class="btn btn-secondary" data-action="end-timer">End timer now</button>
        </div>` : ''}
      </section>`;
  }

  function renderRevealAction() {
    return `
      <section class="panel action-panel">
        <p class="kicker">Voting ended</p>
        <h3>Revealing the vote result…</h3>
      </section>`;
  }

  function renderVotingAction() {
    return `
      <section class="panel action-panel vote-action guess-panel">
        ${renderTimerBlock('Voting ends in')}
        <h3>Click on player(s) to vote</h3>
      </section>`;
  }

  function renderHostVotingAction() {
    return `
      <section class="panel action-panel vote-action timer-panel">
        ${renderTimerBlock('Voting ends in')}
        <div class="host-end-vote">
          <button type="button" class="btn btn-secondary" data-action="end-vote">End voting now</button>
        </div>
      </section>`;
  }

  function renderGuessProgressPanel() {
    const submitted = (view.guessProgress && view.guessProgress.submitted) || 0;
    if (!submitted) return '';
    return `
      <div class="clue-progress">
        <span>Guess is in</span>
      </div>`;
  }

  function renderHostGuessAction() {
    return `
      <section class="panel action-panel guess-panel">
        ${renderTimerBlock('Guess ends in')}
        <h3>Impostors are guessing</h3>
        <form id="guessForm" novalidate>
          <div class="inline-field">
            <input id="guessInput" type="text" maxlength="40" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="Guess for the impostors" value="${esc(inputs.guess)}">
            <button type="submit" class="btn btn-primary">Enter</button>
          </div>
          <p id="guessError" class="form-error" role="alert"></p>
        </form>
        <p class="section-sub">The impostors get one guess at the crew word. Any impostor can enter it.</p>
        ${renderGuessProgressPanel()}
      </section>`;
  }

  function renderGuessRevealAction() {
    return `
      <section class="panel action-panel guess-panel">
        <p class="kicker">Guess submitted</p>
        <h3>Checking the guess…</h3>
      </section>`;
  }

  function renderGuessAction() {
    const player = view.you;
    const progress = view.guessProgress || { submitted: 0, needed: 0 };
    const progressMarkup = renderGuessProgressPanel();

    if (player.isGuesser) {
      if (player.hasGuessed) {
        return `
          <section class="panel action-panel guess-panel">
            <p class="kicker">Guess locked</p>
            <h3>Checking your guess…</h3>
            ${progressMarkup}
          </section>`;
      }

      return `
        <section class="panel action-panel guess-panel">
          ${renderTimerBlock('Guess ends in')}
          <h3>Guess the crew word.</h3>
          <form id="guessForm" novalidate>
            <div class="inline-field">
              <input id="guessInput" type="text" maxlength="40" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="Your guess for the crew word" value="${esc(inputs.guess)}">
              <button type="submit" class="btn btn-primary">Enter</button>
            </div>
            <p id="guessError" class="form-error" role="alert"></p>
          </form>
          <p class="section-sub">The impostors get one guess at the crew word. Any impostor can enter it.</p>
          ${progressMarkup}
        </section>`;
    }

    if (player.isVotedOut) {
      return `
        <section class="panel action-panel guess-panel">
          ${renderTimerBlock('Guess ends in')}
          <p class="kicker">You are out</p>
          <h3>You were voted out.</h3>
          ${progressMarkup}
        </section>`;
    }

    return `
      <section class="panel action-panel guess-panel">
        ${renderTimerBlock('Guess ends in')}
        <h3>Impostors are guessing</h3>
        ${progressMarkup}
      </section>`;
  }

  /* ------------------------------ results view ------------------------------ */

  function renderResults() {
    const reveal = view.reveal;
    const isHost = view.you.role === 'host';
    const crewWon = reveal.outcome === 'crew';
    const countById = new Map((reveal.voteCounts || []).map((entry) => [entry.id, entry.count]));
    const votersByTarget = new Map();
    for (const vote of reveal.votes || []) {
      for (const targetId of vote.targetIds || []) {
        if (!votersByTarget.has(targetId)) votersByTarget.set(targetId, []);
        votersByTarget.get(targetId).push(vote.voterName);
      }
    }

    const roleRows = reveal.roles.map((player) => {
      const tally = countById.get(player.id) || 0;
      const tallyMarkup = '';
      const roleTag = player.role
        ? `<span class="role-tag role-${player.role}">${player.role === 'crew' ? 'CREW' : 'IMPOSTOR'}</span>`
        : '';
      const votersMarkup = `<div class="roster-voters"><span class="vote-total ${player.isVotedOut ? 'is-out' : ''}">${tally}</span><div class="roster-voter-names">${renderVoterRows(votersByTarget.get(player.id) || [])}</div></div>`;
      return `
        <div class="result-role ${player.role ? `role-row-${player.role}` : ''} ${player.role === 'impostor' ? 'is-imp' : ''} ${player.isVotedOut ? 'is-out' : ''}">
          <div class="result-tags">
            ${roleTag}
          </div>
          <div class="result-role-info">
            <span class="avatar ${avatarClass(player.name)}">${esc(initials(player.name))}</span>
            <div class="result-line">
              <span class="result-role-name">${esc(player.name)} ${tallyMarkup}</span>
              <span class="result-clue">${player.clue ? esc(player.clue) : 'No clue'}</span>
            </div>
          </div>
          ${votersMarkup}
        </div>`;
    }).join('');

    const firstGuess = (reveal.guesses || [])[0];
    const guessedMarkup = firstGuess
      ? `<p class="result-guessed">Impostors guessed <strong>${esc(firstGuess.guess)}</strong></p>`
      : '';

    return `
      <section class="result-hero ${crewWon ? 'win-crew' : 'win-imp'}">
        <div class="result-topline">
          <span class="result-stamp">${crewWon ? 'CREW WINS' : 'IMPOSTORS WIN'}</span>
        </div>
        ${guessedMarkup}
        <div class="word-reveal">
          <div class="reveal-word crew"><span>CREW WORD</span><strong>${esc(reveal.crewWord)}</strong></div>
          <div class="reveal-link" aria-hidden="true">vs</div>
          <div class="reveal-word imp"><span>IMPOSTOR WORD</span><strong>${esc(reveal.impostorWord)}</strong></div>
        </div>
      </section>

      <div class="result-grid">
        <section class="panel result-roster">
          <div class="panel-head">
            <div class="roster-head roster-head-game"><span class="roster-side"><p class="kicker">Crew</p><span class="count-badge crew-badge">${reveal.roles.filter((player) => player.role === 'crew').length}</span></span><span class="roster-side"><p class="kicker">Impostors</p><span class="count-badge impostor-badge">${reveal.roles.filter((player) => player.role === 'impostor').length}</span></span></div>
          </div>
          <div class="result-role-list">${roleRows}</div>
        </section>
      </div>
      ${renderHostListLobbyButton()}

      ${isHost ? '' : `<p class="result-footer-note">Waiting for <svg class="crown-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 18h18l1.1-10.5-6.1 3.8L12 4.5 8 11.3 1.9 7.5 3 18Z"/><path d="M5 21h14"/></svg><strong>${esc(view.hostName)}</strong> to return to lobby.</p>`}`;
  }

  /* ------------------------------ timer ------------------------------ */

  function startTicker() {
    stopTicker();
    if (!view || (view.phase !== 'discussion' && view.phase !== 'voting' && view.phase !== 'guess') || !view.deadline) return;

    const tick = () => {
      const digits = appMain.querySelector('[data-timer-digits]');
      if (!digits) {
        stopTicker();
        return;
      }
      const remaining = Math.max(0, view.deadline - (Date.now() + clockOffset));
      const wrapper = digits.closest('[data-timer]');
      const sub = appMain.querySelector('[data-timer-sub]');

      digits.textContent = formatTime(Math.ceil(remaining / 1000));
      if (wrapper) wrapper.classList.toggle('is-urgent', remaining > 0 && remaining <= 10000);
      if (sub && remaining <= 0) sub.textContent = 'Time’s up — opening the vote…';
    };

    tick();
    tickHandle = setInterval(tick, 200);
  }

  /* ------------------------------ app events ------------------------------ */

  function submitSetup() {
    const crewWord = hostDraft.customCrew.replace(/\s+/g, ' ').trim();
    const impostorWord = hostDraft.customImpostor.replace(/\s+/g, ' ').trim();
    if (!crewWord || !impostorWord) {
      setSetupError('Enter both a crew word and an impostor word.');
      return;
    }
    if (Array.from(crewWord).length > 32 || Array.from(impostorWord).length > 32) {
      setSetupError('Keep both words to 32 characters or fewer.');
      return;
    }
    if (crewWord.toLocaleLowerCase() === impostorWord.toLocaleLowerCase()) {
      setSetupError('The crew word and impostor word must be different.');
      return;
    }

    const timerSec = Number(hostDraft.timerSec);
    if (!Number.isInteger(timerSec) || timerSec < 180 || timerSec > 1200) {
      setSetupError('Choose a discussion timer between 3 and 20 minutes.');
      return;
    }

    const voteSec = Number(hostDraft.voteSec);
    if (!Number.isInteger(voteSec) || voteSec < 60 || voteSec > 300) {
      setSetupError('Choose a voting timer between 1 and 5 minutes.');
      return;
    }

    const guessSec = Number(hostDraft.guessSec);
    if (!Number.isInteger(guessSec) || guessSec < 30 || guessSec > 300) {
      setSetupError('Choose a guess timer between 30 seconds and 5 minutes.');
      return;
    }

    setSetupError('');
    emitAck('host:ready', { crewWord, impostorWord, timerSec, voteSec, guessSec }, (response) => {
      if (!response.ok) setSetupError(response.error || 'Could not start the round.');
    });
  }

  function submitHostClue() {
    const turn = view && view.clueTurn;
    if (!turn) return;
    const raw = inputs.clue.trim();
    const errorEl = document.getElementById('hostClueError');
    if (!raw) {
      if (errorEl) errorEl.textContent = 'Enter a clue word first.';
      return;
    }
    if (/\s/.test(raw)) {
      if (errorEl) errorEl.textContent = 'Enter one word only. No spaces.';
      return;
    }

    emitAck('host:clue', { playerId: turn.id, clue: raw }, (response) => {
      if (!response.ok) {
        const el = document.getElementById('hostClueError');
        if (el) el.textContent = response.error || 'Could not lock in that clue.';
        return;
      }
      inputs.clue = '';
    });
  }

  function submitClue() {
    const raw = inputs.clue.trim();
    const errorEl = document.getElementById('clueError');
    if (!raw) {
      if (errorEl) errorEl.textContent = 'Enter a clue word first.';
      return;
    }
    if (/\s/.test(raw)) {
      if (errorEl) errorEl.textContent = 'Enter one word only. No spaces.';
      return;
    }

    emitAck('player:clue', { clue: raw }, (response) => {
      if (!response.ok) {
        const el = document.getElementById('clueError');
        if (el) el.textContent = response.error || 'Could not lock in that clue.';
        return;
      }
      inputs.clue = '';
    });
  }

  function castVote(targets) {
    emitAck('player:vote', { targetIds: targets }, () => {});
  }

  function submitGuess() {
    const raw = inputs.guess.trim();
    if (!raw) {
      const errorEl = document.getElementById('guessError');
      if (errorEl) errorEl.textContent = 'Enter the crew word you want to guess.';
      return;
    }

    emitAck('player:guess', { guess: raw }, (response) => {
      if (!response.ok) {
        const errorEl = document.getElementById('guessError');
        if (errorEl) errorEl.textContent = response.error || 'Could not submit that guess.';
        return;
      }
      inputs.guess = '';
    });
  }

  function handleAppClick(event) {
    if (!view) return;
    const voteRow = event.target.closest('[data-vote]');
    if (voteRow) {
      toggleVote(voteRow.dataset.id);
      return;
    }
    const target = event.target.closest('[data-action]');
    if (!target) return;

    if (target.dataset.action) {
      const action = target.dataset.action;

      if (action === 'kick-player') {
        const playerId = target.dataset.id;
        const player = view.players.find((entry) => entry.id === playerId);
        if (!window.confirm(`Kick ${player ? player.name : 'this player'} from the lobby?`)) return;
        emitAck('host:kick', { playerId }, (response) => {
          if (!response.ok) showToast(response.error || 'Could not kick that player.');
        });
        return;
      }

      if (action === 'kick-spectator') {
        const spectatorId = target.dataset.id;
        const spectator = (view.spectators || []).find((entry) => entry.id === spectatorId);
        if (!window.confirm(`Kick ${spectator ? spectator.name : 'this spectator'} from the lobby?`)) return;
        emitAck('host:kick-spectator', { spectatorId }, (response) => {
          if (!response.ok) showToast(response.error || 'Could not kick that spectator.');
        });
        return;
      }

      if (action === 'spectator-join-players') {
        emitAck('spectator:join-players', {}, (response) => {
          if (!response.ok) showToast(response.error || 'Could not join the players.');
        });
        return;
      }

      if (action === 'join-players') {
        emitAck('host:join-players', {}, (response) => {
          if (!response.ok) showToast(response.error || 'Could not join the players.');
        });
        return;
      }

      if (action === 'join-spectators') {
        if (view.you.role === 'host') {
          emitAck('host:join-spectators', {}, (response) => {
            if (!response.ok) showToast(response.error || 'Could not join the spectators.');
          });
          return;
        }
        emitAck('player:join-spectators', {}, (response) => {
          if (!response.ok) showToast(response.error || 'Could not join the spectators.');
        });
        return;
      }

      if (action === 'become-host') {
        emitAck('player:become-host', {}, (response) => {
          if (!response.ok) showToast(response.error || 'Could not become host.');
        });
        return;
      }

      if (action === 'start-game') {
        emitAck('host:start', {}, (response) => {
          if (!response.ok) showToast(response.error || 'Could not start the game.');
        });
        return;
      }

      if (action === 'end-timer') {
        if (!window.confirm('End the timer now?\n\nVoting will open right away.')) return;
        emitAck('host:end-timer', {}, (response) => {
          if (!response.ok) showToast(response.error || 'Could not end the timer.');
        });
        return;
      }

      if (action === 'end-vote') {
        if (!window.confirm('Close voting now?\n\nAnyone who has not voted will be marked as not voted.')) return;
        emitAck('host:end-vote', {}, (response) => {
          if (!response.ok) showToast(response.error || 'Could not close the vote.');
        });
        return;
      }

      if (action === 'go-home') {
        emitAck('room:leave', {}, (response) => {
          if (!response.ok) {
            showToast(response.error || 'Could not go back to the homepage.');
            return;
          }
          view = null;
          lobbyInfo = null;
          showLanding();
        });
        return;
      }

      if (action === 'back-lobby') {
        if (!window.confirm('Go back to the lobby?\n\nThis ends the current round for everyone. Players keep their seats.')) return;
        emitAck('host:lobby', {}, (response) => {
          if (!response.ok) showToast(response.error || 'Could not return to the lobby.');
        });
      }
      return;
    }
  }

  function handleAppInput(event) {
    const target = event.target;
    if (!target || !target.id) return;

    if (target.id === 'customCrew') {
      hostDraft.customCrew = target.value;
      setSetupError('');
    } else if (target.id === 'customImpostor') {
      hostDraft.customImpostor = target.value;
      setSetupError('');
    } else if (target.id === 'timerSlider' || target.id === 'voteSlider' || target.id === 'guessSlider') {
      const value = Number(target.value);
      if (target.id === 'voteSlider') hostDraft.voteSec = value;
      else if (target.id === 'guessSlider') hostDraft.guessSec = value;
      else hostDraft.timerSec = value;
      setSetupError('');
      const previewId = target.id === 'voteSlider' ? 'votePreview' : target.id === 'guessSlider' ? 'guessPreview' : 'timerPreview';
      const preview = document.getElementById(previewId);
      if (preview) {
        preview.textContent = Number.isFinite(value) && value > 0
          ? formatTime(Math.round(value))
          : '--:--';
      }
    } else if (target.id === 'impostorSlider') {
      const label = document.getElementById('impostorCountLabel');
      if (label) label.textContent = `${Number(target.value)} impostors`;
    } else if (target.id === 'hostClueInput') {
      inputs.clue = target.value;
      clearInlineError('hostClueError');
    } else if (target.id === 'clueInput') {
      inputs.clue = target.value;
      clearInlineError('clueError');
    } else if (target.id === 'guessInput') {
      inputs.guess = target.value;
      clearInlineError('guessError');
    }
  }

  function handleAppChange(event) {
    const target = event.target;
    if (!target) return;

    if (target.id === 'impostorSlider') {
      emitAck('host:impostors', { impostors: Number(target.value) }, (response) => {
        if (!response.ok) showToast(response.error || 'Could not change the role split.');
      });
      return;
    }

  }

  function toggleVote(id) {
    const me = selfPlayer();
    const picks = new Set((me && me.votedFor) || []);
    const needed = view.you.votesAllowed;

    if (picks.has(id)) {
      picks.delete(id);
    } else if (needed === 1) {
      picks.clear();
      picks.add(id);
    } else if (picks.size >= needed) {
      showToast(`You can pick up to ${needed} players. Remove one first to swap.`);
      return;
    } else {
      picks.add(id);
    }
    castVote(Array.from(picks));
  }

  function handleAppSubmit(event) {
    const form = event.target;
    if (!form || !form.id) return;

    if (form.id === 'setupForm') {
      event.preventDefault();
      submitSetup();
    } else if (form.id === 'hostClueForm') {
      event.preventDefault();
      submitHostClue();
    } else if (form.id === 'clueForm') {
      event.preventDefault();
      submitClue();
    } else if (form.id === 'guessForm') {
      event.preventDefault();
      submitGuess();
    }
  }

  function bindApp() {
    appEl.addEventListener('click', handleAppClick);
    appEl.addEventListener('input', handleAppInput);
    appEl.addEventListener('change', handleAppChange);
    appEl.addEventListener('submit', handleAppSubmit);
  }

  /* ------------------------------ init ------------------------------ */

  function init() {
    landingEl = document.getElementById('landing');
    appEl = document.getElementById('app');
    appHeader = document.getElementById('appHeader');
    appMain = document.getElementById('appMain');
    hostBar = document.getElementById('hostBar');

    codeForm = document.getElementById('joinForm');
    playerNameInput = document.getElementById('landingName');
    nameNote = document.getElementById('nameNote');
    nameSubmit = document.getElementById('nameSubmit');
    nameError = document.getElementById('nameError');
    activeGamesList = document.getElementById('activeGames');

    bindLanding();
    bindApp();

    socket = io({ reconnection: true });

    socket.on('connect', () => {
      updateLanding();
    });

    socket.on('rooms', (list) => {
      activeGames = Array.isArray(list) ? list : [];
      renderActiveGames();
    });

    socket.on('disconnect', () => {
      updateLanding();
      if (landingEl.hidden) showToast('Connection lost. Reconnecting…');
    });

    socket.on('connect_error', () => {
      updateLanding();
    });

    socket.on('lobby', (info) => {
      applyLobby(info);
    });

    socket.on('state', (state) => {
      applyState(state);
    });

    socket.on('notice', (payload) => {
      if (payload && payload.message) showToast(payload.message);
    });

    socket.on('room:closed', (payload) => {
      view = null;
      lobbyInfo = null;
      if (payload && payload.message) {
        showToast(payload.message);
      }
      showLanding();
    });

    updateLanding();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
