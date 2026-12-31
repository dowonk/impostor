(() => {
  'use strict';

  const LOGO = `
    <svg class="brand-mark" viewBox="0 0 40 40" aria-hidden="true">
      <rect width="40" height="40" rx="12" fill="#ffc857"/>
      <g fill="#101627">
        <path d="M14.8 5.2h10.4l1.6 5.4H13.2Z"/>
        <rect x="10.6" y="9.4" width="18.8" height="2" rx="1"/>
        <circle cx="20" cy="14.6" r="4.4"/>
        <path d="M20 20.6 16.4 19.2c-2.3.5-3.7 2-4 4.3L10.8 34.5h18.4l-1.6-11c-.3-2.3-1.7-3.8-4-4.3Z"/>
      </g>
      <path d="M20 20.6 17.9 34.5h4.2Z" fill="#ffc857"/>
    </svg>`;

  const ICON = {
    crown: '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 18h18l1.1-10.5-6.1 3.8L12 4.5 8 11.3 1.9 7.5 3 18Z"/><path d="M5 21h14"/></svg>',
    refresh: '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11a8 8 0 0 0-14.9-3M4 4v4h4M4 13a8 8 0 0 0 14.9 3M20 20v-4h-4"/></svg>',
    door: '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M10 4H5v16h5M14 8l4 4-4 4M18 12H9"/></svg>',
    arrow: '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12h16M14 6l6 6-6 6"/></svg>',
    eye: '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M2.5 12s3.6-6.5 9.5-6.5 9.5 6.5 9.5 6.5-3.6 6.5-9.5 6.5S2.5 12 2.5 12Z"/><circle cx="12" cy="12" r="2.8"/></svg>'
  };

  const PHASES = {
    lobby: { label: 'Lobby' },
    setup: { label: 'Round setup' },
    clue: { label: 'Entering Clues' },
    discussion: { label: 'Discussion' },
    voting: { label: 'Voting' },
    guess: { label: 'Impostor guess' },
    results: { label: 'Results' }
  };

  let socket = null;
  let view = null;
  let lobbyInfo = null;
  let clockOffset = 0;
  let tickHandle = null;
  let toastTimer = null;

  let hostDraft = {
    customCrew: '',
    customImpostor: '',
    timerSec: 600,
    voteSec: 180,
    guessSec: 60
  };
  let inputs = { clue: '', guess: '', name: '' };
  let voteSelection = new Set();
  let landingBusy = { player: false, spectate: false };

  let landingEl;
  let appEl;
  let appHeader;
  let appMain;
  let hostBar;
  let toastEl;
  let playerForm;
  let playerName;
  let playerSubmit;
  let playerLock;
  let playerError;
  let spectatorForm;
  let spectatorSubmit;
  let spectatorLock;
  let spectatorError;
  let lobbyPlayersList;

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

  function nameOf(id) {
    const player = view && view.players.find((entry) => entry.id === id);
    return player ? player.name : '';
  }

  function selfPlayer() {
    return view && view.you.role === 'player'
      ? view.players.find((player) => player.id === view.you.id)
      : null;
  }

  /* ------------------------------ toast & ack ------------------------------ */

  function showToast(message) {
    if (!toastEl || !message) return;
    toastEl.textContent = message;
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('show'), 3800);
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
    renderLandingPlayers();
    syncLandingControls();
  }

  function renderLandingPlayers() {
    if (!lobbyPlayersList) return;
    const hostName = lobbyInfo && lobbyInfo.hostName;
    const players = (lobbyInfo && Array.isArray(lobbyInfo.players)) ? lobbyInfo.players : [];
    const tiles = [];

    if (hostName) {
      tiles.push(`<div class="player-tile"><span class="player-tile-name">${esc(hostName)} <span class="role-tag role-host">Host</span></span></div>`);
    }
    players.forEach((player) => {
      tiles.push(`<div class="player-tile"><span class="player-tile-name">${esc(player.name)}${player.connected === false ? ' <span class="out-tag">left</span>' : ''}</span></div>`);
    });

    lobbyPlayersList.innerHTML = tiles.length
      ? `<div class="player-grid">${tiles.join('')}</div>`
      : '<p class="section-sub">No one has joined yet. Be the first at the table.</p>';
  }

  function syncLandingControls() {
    if (!playerForm) return;

    const connected = Boolean(socket && socket.connected);
    const hasInfo = Boolean(lobbyInfo);

    let playerNote = '';
    if (!connected || !hasInfo) playerNote = 'Connecting to the lobby…';
    else if (!lobbyInfo.canJoin) playerNote = 'A game is in progress. You can join when the host returns to the lobby.';
    const playerLocked = Boolean(playerNote);

    playerForm.classList.toggle('is-locked', playerLocked);
    playerName.disabled = playerLocked;
    playerSubmit.disabled = playerLocked || landingBusy.player;
    playerLock.hidden = !playerLocked;
    if (playerLocked) playerLock.textContent = playerNote;

    let spectatorNote = '';
    if (!connected || !hasInfo) spectatorNote = 'Connecting to the lobby…';
    else if (!lobbyInfo.canSpectate) spectatorNote = 'Spectating opens when the round starts.';
    const spectatorLocked = Boolean(spectatorNote);

    spectatorForm.classList.toggle('is-locked', spectatorLocked);
    spectatorSubmit.disabled = spectatorLocked || landingBusy.spectate;
    spectatorLock.hidden = !spectatorLocked;
    if (spectatorLocked) spectatorLock.textContent = spectatorNote;
  }

  function handleSpectatorSubmit(event) {
    event.preventDefault();
    spectatorError.textContent = '';

    if (!socket || !socket.connected) {
      spectatorError.textContent = 'Still connecting. Try again in a moment.';
      return;
    }

    landingBusy.spectate = true;
    syncLandingControls();

    emitAck('join:spectator', {}, (response) => {
      landingBusy.spectate = false;
      if (!response.ok) {
        spectatorError.textContent = response.error || 'Could not join as a spectator.';
      }
      syncLandingControls();
    });
  }

  function handleLandingSubmit(event) {
    event.preventDefault();
    const input = playerName;
    const errorEl = playerError;

    errorEl.textContent = '';

    if (!socket || !socket.connected) {
      errorEl.textContent = 'Still connecting. Try again in a moment.';
      return;
    }

    const raw = input.value.replace(/\s+/g, ' ').trim();
    const length = Array.from(raw).length;
    if (length < 2 || length > 20) {
      errorEl.textContent = 'Enter a name with 2–20 characters.';
      input.focus();
      return;
    }
    if (!/[\p{L}\p{N}]/u.test(raw)) {
      errorEl.textContent = 'Include at least one letter or number.';
      input.focus();
      return;
    }

    landingBusy.player = true;
    syncLandingControls();

    emitAck('join:player', { name: raw }, (response) => {
      landingBusy.player = false;
      if (!response.ok) {
        errorEl.textContent = response.error || 'Could not join the lobby.';
        syncLandingControls();
        input.focus();
        return;
      }
      input.value = '';
      errorEl.textContent = '';
      syncLandingControls();
    });
  }

  function bindLanding() {
    playerForm.addEventListener('submit', handleLandingSubmit);
    spectatorForm.addEventListener('submit', handleSpectatorSubmit);

    playerName.addEventListener('input', () => { playerError.textContent = ''; });
  }

  function showLanding() {
    landingEl.hidden = false;
    appEl.hidden = true;
    hostBar.hidden = true;
    hostBar.innerHTML = '';
    document.body.classList.remove('has-hostbar');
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
    lobbyInfo = info;
    voteSelection.clear();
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
      if (next.phase === 'voting') voteSelection.clear();
      if (next.phase === 'guess') inputs.guess = '';
    }
    if (next.phase === 'clue' && previousTurnId !== nextTurnId) inputs.clue = '';

    if (next.phase === 'voting') {
      for (const id of Array.from(voteSelection)) {
        if (!next.players.some((player) => player.id === id)) voteSelection.delete(id);
      }
    }

    showApp();
    render({ resetScroll: phaseChanged });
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
      if (['clue', 'discussion', 'voting', 'guess'].includes(view.phase)) spectatorMarkup = renderSpectatorGame();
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
      case 'guess':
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
    const show = view && view.you.role === 'host' && view.phase !== 'lobby';
    if (!show) {
      hostBar.hidden = true;
      hostBar.innerHTML = '';
      document.body.classList.remove('has-hostbar');
      return;
    }

    hostBar.hidden = false;
    document.body.classList.add('has-hostbar');
    hostBar.innerHTML = `
      <div class="host-bar-inner">
        <div class="host-bar-actions">
          <button type="button" class="btn btn-outline" data-action="back-lobby">${ICON.door} Back to lobby</button>
        </div>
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
          <p class="kicker">Round setup</p>
          <h2>Waiting for a host.</h2>
          <button type="button" class="btn btn-primary btn-block spaced-top" data-action="become-host">${ICON.crown} Become Host</button>
        </section>

        <aside class="side-stack">
          ${renderSetupRoster()}
        </aside>
      </div>`;
  }

  /* ------------------------------ setup view ------------------------------ */

  function renderSetupRoster() {
    const isHost = view.you.role === 'host';
    const rows = view.players.map((player) => `
      <div class="roster-row">
        <span class="avatar avatar-sm ${avatarClass(player.name)}">${esc(initials(player.name))}</span>
        <span class="roster-name">${esc(player.name)}${player.connected === false ? ' <span class="out-tag">left</span>' : ''}</span>
        ${isHost ? `<button type="button" class="btn-kick" data-action="kick-player" data-id="${esc(player.id)}">Kick</button>` : ''}
      </div>`).join('');

    return `
      <section class="panel roster-panel">
        <div class="panel-head">
          <div><p class="kicker">Lobby</p><h3 class="roster-title">Players <span class="count-badge">${view.playerCount}</span></h3></div>
        </div>
        <div class="roster-list">${rows}</div>
        ${isHost ? '<button type="button" class="btn btn-outline btn-block spaced-top" data-action="join-players">Join Players</button>' : ''}
      </section>`;
  }

  function renderSetup() {
    if (view.you.role !== 'host') return renderSetupWaiting();
    return renderSetupHost();
  }

  function renderSetupWaiting() {
    const impostors = view.impostorCount == null ? 0 : view.impostorCount;
    return `
      <div class="page-grid waiting-layout">
        <section class="panel waiting-panel">
          <div class="orbit" aria-hidden="true">
            <div class="orbit-core">${ICON.eye}</div>
            <span class="orbit-dot d1"></span>
            <span class="orbit-dot d2"></span>
            <span class="orbit-dot d3"></span>
          </div>
          <p class="kicker">Round setup</p>
          <h2>${esc(view.hostName)} is choosing the words.</h2>
          <div class="waiting-pills">
            <span class="pill imp">${impostors} ${plural(impostors, 'impostor', 'impostors')}</span>
          </div>
        </section>

        <aside class="side-stack">
          ${renderSetupRoster()}
        </aside>
      </div>`;
  }

  function renderSetupHost() {
    const timerValue = Number(hostDraft.timerSec);
    const timerPreview = Number.isFinite(timerValue) && timerValue > 0
      ? formatTime(Math.min(Math.round(timerValue), 900))
      : '--:--';
    const timerSliderValue = Number.isFinite(timerValue)
      ? Math.min(900, Math.max(60, Math.round(timerValue)))
      : 600;
    const voteValue = Number(hostDraft.voteSec);
    const votePreview = Number.isFinite(voteValue) && voteValue > 0
      ? formatTime(Math.min(Math.round(voteValue), 900))
      : '--:--';
    const voteSliderValue = Number.isFinite(voteValue)
      ? Math.min(900, Math.max(60, Math.round(voteValue)))
      : 180;
    const guessValue = Number(hostDraft.guessSec);
    const guessPreview = Number.isFinite(guessValue) && guessValue > 0
      ? formatTime(Math.min(Math.round(guessValue), 900))
      : '--:--';
    const guessSliderValue = Number.isFinite(guessValue)
      ? Math.min(900, Math.max(60, Math.round(guessValue)))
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

          <div class="timer-section">
            <div class="timer-head">
              <p class="kicker">Discussion timer</p>
              <div class="timer-preview" id="timerPreview">${timerPreview}</div>
            </div>
            <div class="timer-slider">
              <input id="timerSlider" type="range" min="60" max="900" step="30" value="${timerSliderValue}" aria-label="Discussion timer in seconds">
            </div>
          </div>

          <div class="timer-section">
            <div class="timer-head">
              <p class="kicker">Voting timer</p>
              <div class="timer-preview" id="votePreview">${votePreview}</div>
            </div>
            <div class="timer-slider">
              <input id="voteSlider" type="range" min="60" max="900" step="30" value="${voteSliderValue}" aria-label="Voting timer in seconds">
            </div>
          </div>

          <div class="timer-section">
            <div class="timer-head">
              <p class="kicker">Guess timer</p>
              <div class="timer-preview" id="guessPreview">${guessPreview}</div>
            </div>
            <div class="timer-slider">
              <input id="guessSlider" type="range" min="60" max="900" step="30" value="${guessSliderValue}" aria-label="Guess timer in seconds">
            </div>
          </div>

          <p id="setupError" class="form-error" role="alert"></p>

          <button type="submit" class="btn btn-primary btn-xl btn-block">Start Game ${ICON.arrow}</button>
        </form>

        <aside class="side-stack">
          ${renderSetupRoster()}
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
      case 'guess':
        actionMarkup = isHost ? renderHostGuessAction() : renderGuessAction();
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
    const hostBanner = host
      ? `<div class="host-banner">
          <span class="host-banner-icon" aria-hidden="true">${ICON.crown}</span>
          <div class="host-banner-text"><small>Host</small><strong>${esc(host)}</strong></div>
        </div>`
      : `<div class="host-banner host-banner-empty"><span class="host-banner-icon" aria-hidden="true">${ICON.crown}</span><div class="host-banner-text"><small>No host yet</small><strong>Waiting for someone to host</strong></div></div>`;
    const playersMarkup = count > 0
      ? `<div class="player-grid">${view.players.map((player) => `<div class="player-tile">
          <span class="avatar ${avatarClass(player.name)}">${esc(initials(player.name))}</span>
          <span class="player-tile-name">${esc(player.name)}${player.connected === false ? ' <span class="out-tag">left</span>' : ''}</span>
        </div>`).join('')}</div>`
      : '<div class="empty-state"><strong>No players yet.</strong><br>Friends join from this same page with the “Player” card.</div>';

    return `
      <section class="panel lobby-main">
        <div class="lobby-head">
          <p class="kicker">Spectating</p>
          <h2>${host ? 'Waiting in the lobby.' : 'Waiting for a host.'}</h2>
          <p class="section-sub">${host ? `${esc(host)} is hosting. The next round starts when they are ready.` : 'A host still needs to open the room. Join the players below if you want to play.'}</p>
        </div>

        ${hostBanner}

        <div class="roster-head">
          <div>
            <p class="kicker">Lobby</p>
            <h3 class="roster-title">Players <span class="count-badge">${count}</span></h3>
          </div>
        </div>
        ${playersMarkup}

        <form id="spectatorJoinForm" class="spectator-join-form" novalidate>
          <label for="spectatorJoinName">Want to play? Join the lobby</label>
          <div class="name-row">
            <input id="spectatorJoinName" type="text" maxlength="20" autocomplete="off" spellcheck="false" value="${esc(inputs.name)}">
            <button type="submit" class="btn btn-primary">Join lobby</button>
          </div>
          <p id="spectatorJoinError" class="form-error" role="alert"></p>
        </form>
      </section>`;
  }

  function submitSpectatorJoin() {
    const raw = inputs.name.replace(/\s+/g, ' ').trim();
    const length = Array.from(raw).length;
    const errorEl = document.getElementById('spectatorJoinError');
    if (length < 2 || length > 20) {
      if (errorEl) errorEl.textContent = 'Enter a name with 2–20 characters.';
      return;
    }
    if (!/[\p{L}\p{N}]/u.test(raw)) {
      if (errorEl) errorEl.textContent = 'Include at least one letter or number.';
      return;
    }

    emitAck('join:player', { name: raw }, (response) => {
      if (!response.ok) {
        const el = document.getElementById('spectatorJoinError');
        if (el) el.textContent = response.error || 'Could not join the lobby.';
        return;
      }
      inputs.name = '';
    });
  }

  function renderSpectatorGame() {
    const total = view.playerCount;
    let actionMarkup = '';

    if (view.phase === 'clue') {
      actionMarkup = `
        <section class="panel action-panel">
          <p class="kicker">Entering Clues</p>
          <h3>${view.clueTurn ? `Waiting for ${esc(view.clueTurn.name)} to give clue` : 'Every clue is in. Starting the timer…'}</h3>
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
          <p class="kicker">Voting is open</p>
        </section>`;
    } else if (view.phase === 'guess') {
      actionMarkup = `
        <section class="panel action-panel guess-panel">
          ${renderTimerBlock('Guess ends in')}
          <p class="kicker">Spectating · impostor guess</p>
          <h3>Impostors are guessing.</h3>
          ${renderGuessProgressPanel()}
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

  function renderTablePanel() {
    const showVotes = ['voting', 'guess'].includes(view.phase);
    const voteTally = new Map((view.voteCounts || []).map((entry) => [entry.id, entry.count]));
    // The vote picker keeps seat order, so only the lobby list is sorted by votes.
    const voteRank = new Map((view.voteCounts || []).map((entry, index) => [entry.id, index]));
    const suspectsOut = Math.max(1, view.impostorCount || 1);
    const topVotedIds = new Set(
      (view.voteCounts || []).filter((entry) => entry.count > 0).slice(0, suspectsOut).map((entry) => entry.id)
    );
    const panelPlayers = view.voteCounts
      ? view.players.slice().sort((a, b) => (voteRank.get(a.id) ?? 0) - (voteRank.get(b.id) ?? 0))
      : view.players;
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
      let clueMarkup;
      if (player.clue) clueMarkup = `<span class="clue-chip">${esc(player.clue)}</span>`;
      else if (isTurn) clueMarkup = '<span class="clue-pending">Entering clue...</span>';
      else if (view.phase === 'clue') clueMarkup = '<span class="clue-pending">Waiting…</span>';
      else clueMarkup = '<span class="clue-pending">No clue</span>';

      let voteMarkup = '';
      const votersMarkup = view.phase === 'voting'
        ? `<div class="roster-voters"><span class="vote-total ${isLeader ? 'is-out' : ''}">${tally}</span>${(votersByTarget.get(player.id) || []).map((name) => `<span class="vote-target">${esc(name)}</span>`).join('')}</div>`
        : '';
      if (showVotes && view.phase !== 'voting') {
        const targets = (player.votedFor || []).map((id) => nameOf(id)).filter(Boolean);
        let targetMarkup;
        if (!player.hasVoted) {
          targetMarkup = `<span class="vote-pending">${view.phase === 'voting' ? 'Deciding…' : 'Did not vote'}</span>`;
        } else if (targets.length === 0) {
          targetMarkup = '<span class="vote-pending">No valid votes</span>';
        } else {
          targetMarkup = targets.map((name) => `<span class="vote-target">${esc(name)}</span>`).join('');
        }
        voteMarkup = `<div class="table-vote"><span class="vote-label">Voted:</span> ${targetMarkup}</div>`;
      }

      return `
        <div class="roster-row ${isYou ? 'is-you' : ''} ${player.isVotedOut ? 'is-out' : ''} ${isTurn ? 'is-turn' : ''}">
          <div class="roster-main">
            <div class="roster-name">
              ${esc(player.name)}
              ${tallyMarkup}
              ${isYou ? '<span class="you-tag">you</span>' : ''}
              ${view.you.role === 'host' && player.role ? `<span class="role-tag role-${player.role}">${player.role === 'crew' ? 'CREW' : 'IMPOSTOR'}</span>` : ''}
              ${player.connected === false ? '<span class="out-tag">left</span>' : ''}
              ${player.isVotedOut ? '<span class="out-tag">voted out</span>' : ''}
            </div>
            <div class="roster-clue">Clue: ${clueMarkup}</div>
            ${voteMarkup}
          </div>
          ${votersMarkup}
        </div>`;
    }).join('');

    return `
      <section class="panel roster-panel">
        <div class="panel-head">
          <div><p class="kicker">Lobby</p><h3 class="roster-title">Players <span class="count-badge">${view.playerCount}</span></h3></div>
        </div>
        <div class="roster-list">${rows}</div>
      </section>`;
  }

  function renderClueAction() {
    const player = view.you;

    if (player.clue) {
      return `
        <section class="panel action-panel">
          <p class="kicker">Clue locked</p>
          <h3>${esc(view.you.name)} entered clue “${esc(player.clue)}”</h3>
          <p class="section-sub">Waiting for the next clue. The <strong>${formatTime(view.timerSec)}</strong> discussion timer starts when every clue is in.</p>
        </section>`;
    }

    if (player.isClueTurn) {
      return `
        <section class="panel action-panel">
          <p class="kicker">Your clue · one word</p>
          <h3>It’s your turn. Drop a clue for your word.</h3>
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
        <h3>${view.clueTurn ? `Waiting for ${esc(view.clueTurn.name)} to give clue` : 'Every clue is in. Starting the timer…'}</h3>
      </section>`;
  }

  function renderHostClueAction() {
    const turn = view.clueTurn;

    const formMarkup = turn
      ? `
        <p class="kicker">Entering Clues</p>
        <h3>Wait for ${esc(turn.name)} to give a clue or enter for them</h3>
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

  function renderTimerBlock(kicker = 'Clues are in! Discussion ends in') {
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

  function renderVotingAction() {
    const player = view.you;
    const needed = player.votesAllowed;
    const me = selfPlayer();
    const picks = new Set((me && me.votedFor) || []);

    const candidates = view.players.filter((entry) => entry.id !== view.you.id);
    const candidateMarkup = candidates.map((candidate) => {
      const checked = picks.has(candidate.id);
      return `
        <label class="candidate ${checked ? 'is-checked' : ''}">
          <input id="vote-${esc(candidate.id)}" type="checkbox" data-vote data-id="${esc(candidate.id)}" ${checked ? 'checked' : ''}>
          <span class="candidate-check" aria-hidden="true"></span>
          <span class="avatar avatar-sm ${avatarClass(candidate.name)}">${esc(initials(candidate.name))}</span>
          <span class="candidate-info">
            <strong>${esc(candidate.name)}</strong>
            <small>${candidate.clue ? `Clue: “${esc(candidate.clue)}”` : 'No clue'}</small>
          </span>
        </label>`;
    }).join('');

    const impostorWord = plural(view.impostorCount, 'impostor', 'impostors');
    const voteWord = plural(needed, 'suspect', 'suspects');

    return `
      <section class="panel action-panel vote-action timer-panel">
        ${renderTimerBlock('Voting ends in')}
        <p class="kicker">Voting is open</p>
        <h3>Who are the impostors?</h3>
        <form id="voteForm" novalidate>
          <div class="vote-candidates">${candidateMarkup}</div>
          <div class="vote-submit-row">
            <span class="vote-count ${picks.size === needed ? 'is-ready' : ''}">${picks.size} / ${needed} selected</span>
          </div>
          <p id="voteError" class="form-error" role="alert"></p>
        </form>
      </section>`;
  }

  function renderHostVotingAction() {
    return `
      <section class="panel action-panel vote-action timer-panel">
        ${renderTimerBlock('Voting ends in')}
        <p class="kicker">Voting is open</p>
        <div class="host-end-vote">
          <button type="button" class="btn btn-secondary" data-action="end-vote">End voting now</button>
        </div>
      </section>`;
  }

  function renderGuessProgressPanel() {
    const submitted = (view.guessProgress && view.guessProgress.submitted) || 0;
    return `
      <div class="clue-progress">
        <span>${submitted ? 'Guess is in' : 'Waiting for a guess…'}</span>
      </div>`;
  }

  function renderHostGuessAction() {
    return `
      <section class="panel action-panel guess-panel">
        ${renderTimerBlock('Guess ends in')}
        <p class="kicker">Impostor guess</p>
        <h3>Impostors are guessing.</h3>
        <p class="section-sub">The impostors get one guess at the crew word. Any impostor can enter it.</p>
        <form id="guessForm" novalidate>
          <div class="inline-field">
            <input id="guessInput" type="text" maxlength="40" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="Guess for the impostors" value="${esc(inputs.guess)}">
            <button type="submit" class="btn btn-primary">Enter</button>
          </div>
          <p id="guessError" class="form-error" role="alert"></p>
        </form>
        ${renderGuessProgressPanel()}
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
          <p class="kicker">Your last shot</p>
          <h3>Guess the crew word.</h3>
          <form id="guessForm" novalidate>
            <div class="inline-field">
              <input id="guessInput" type="text" maxlength="40" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="Your guess for the crew word" value="${esc(inputs.guess)}">
              <button type="submit" class="btn btn-primary">Enter</button>
            </div>
            <p id="guessError" class="form-error" role="alert"></p>
          </form>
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
        <p class="kicker">Impostor guess</p>
        <h3>Impostors are guessing.</h3>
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
      const isYou = view.you.role === 'player' && player.id === view.you.id;
      const tally = countById.get(player.id) || 0;
      const tallyMarkup = '';
      const roleTag = player.role
        ? `<span class="role-tag role-${player.role}">${player.role === 'crew' ? 'CREW' : 'IMPOSTOR'}</span>`
        : '';
      const votersMarkup = `<div class="roster-voters"><span class="vote-total ${player.isVotedOut ? 'is-out' : ''}">${tally}</span>${(votersByTarget.get(player.id) || []).map((name) => `<span class="vote-target">${esc(name)}</span>`).join('')}</div>`;
      return `
        <div class="result-role ${player.role === 'impostor' ? 'is-imp' : ''} ${player.isVotedOut ? 'is-out' : ''}">
          <div class="result-tags">
            ${roleTag}
            ${player.isVotedOut ? '<span class="out-tag">voted out</span>' : ''}
          </div>
          <span class="avatar ${avatarClass(player.name)}">${esc(initials(player.name))}</span>
          <div class="result-role-info">
            <div class="result-role-name">${esc(player.name)} ${tallyMarkup} ${isYou ? '<span class="you-tag">you</span>' : ''}</div>
            <div class="result-clue">${player.clue ? `Clue: <strong>${esc(player.clue)}</strong>` : 'No clue'}</div>
          </div>
          ${votersMarkup}
        </div>`;
    }).join('');

    const firstGuess = (reveal.guesses || [])[0];
    const guessedMarkup = firstGuess
      ? `<p class="result-guessed">Impostors guessed ${esc(firstGuess.guess)}</p>`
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
          <div class="result-role-list">${roleRows}</div>
        </section>
      </div>

      <p class="result-footer-note">${isHost
        ? 'Use the host controls below to return to round setup.'
        : `Waiting for ${esc(view.hostName)} to return to round setup.`}</p>`;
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
    if (!Number.isInteger(timerSec) || timerSec < 10 || timerSec > 900) {
      setSetupError('Choose a discussion timer between 10 and 900 seconds.');
      return;
    }

    const voteSec = Number(hostDraft.voteSec);
    if (!Number.isInteger(voteSec) || voteSec < 10 || voteSec > 900) {
      setSetupError('Choose a voting timer between 10 and 900 seconds.');
      return;
    }

    const guessSec = Number(hostDraft.guessSec);
    if (!Number.isInteger(guessSec) || guessSec < 10 || guessSec > 900) {
      setSetupError('Choose a guess timer between 10 and 900 seconds.');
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
    emitAck('player:vote', { targetIds: targets }, (response) => {
      if (!response.ok) {
        const el = document.getElementById('voteError');
        if (el) el.textContent = response.error || 'Could not save that pick.';
        showToast(response.error || 'Could not save that pick.');
      }
    });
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
    const target = event.target.closest('[data-action]');
    if (!target || !view) return;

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

      if (action === 'join-players') {
        if (!window.confirm('Join the players?\n\nYou will leave the host seat and play as a player. Another player can then become host.')) return;
        emitAck('host:join-players', {}, (response) => {
          if (!response.ok) showToast(response.error || 'Could not join the players.');
        });
        return;
      }

      if (action === 'become-host') {
        if (!window.confirm('Become the host?')) return;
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
          ? formatTime(Math.min(Math.round(value), 900))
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
    } else if (target.id === 'spectatorJoinName') {
      inputs.name = target.value;
      clearInlineError('spectatorJoinError');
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

    if (target.matches && target.matches('[data-vote]')) {
      const id = target.dataset.id;
      const me = selfPlayer();
      const picks = new Set((me && me.votedFor) || []);
      const needed = view.you.votesAllowed;

      if (target.checked) {
        if (needed === 1) {
          picks.clear();
          picks.add(id);
        } else if (picks.size >= needed) {
          const el = document.getElementById('voteError');
          const message = `You can pick up to ${needed} players. Remove one first to swap.`;
          if (el) el.textContent = message;
          target.checked = false;
          return;
        } else {
          picks.add(id);
        }
      } else {
        picks.delete(id);
      }
      clearInlineError('voteError');
      castVote(Array.from(picks));
    }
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
    } else if (form.id === 'voteForm') {
      event.preventDefault();
    } else if (form.id === 'spectatorJoinForm') {
      event.preventDefault();
      submitSpectatorJoin();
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
    toastEl = document.getElementById('toast');

    playerForm = document.getElementById('playerForm');
    playerName = document.getElementById('playerName');
    playerSubmit = document.getElementById('playerSubmit');
    playerLock = document.getElementById('playerLock');
    playerError = document.getElementById('playerError');


    spectatorForm = document.getElementById('spectatorForm');
    spectatorSubmit = document.getElementById('spectatorSubmit');
    spectatorLock = document.getElementById('spectatorLock');
    spectatorError = document.getElementById('spectatorError');

    lobbyPlayersList = document.getElementById('lobbyPlayersList');

    bindLanding();
    bindApp();

    socket = io({ reconnection: true });

    socket.on('connect', () => {
      updateLanding();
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

    updateLanding();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
