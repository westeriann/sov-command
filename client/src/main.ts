import { Capitals } from './capitals';
import { customPlanet, useCustomPlanet } from './planet-assets';
import { BIOME_KEYS } from '../../shared/planet-gen';
import { ScenarioEditor } from './scenario-editor';
import { applyScenario, registerScenario, type RawWorld, type Scenario } from '../../shared/scenario';
import { EVENTS } from '../../shared/events';
import { TradeMenu } from './trade-menu';
import { allDev } from './dev';
import { BranchWindow } from './research-tree';
import { installTableSort } from './sort-tables';
import { nightness, sunDir, sunHeight } from './sun';
import { Seas } from './sunlight';
import { Shipping } from './shipping';
import { ProvinceScenes, provinceMood } from './province-scenes';
import { RoadTool } from './road-tool';
import { BuildMode } from './build-mode';
import { NationCard } from './nation-card';
import { art } from './art-icons';
import { domainOf } from '../../shared/military';
import type { AuthResponse } from '../../shared/protocol';
import { DiplomacyPanel } from './diplomacy-panel';
import { ASSET_BASE, OFFLINE } from './config';
import { LocalConnection, startWorld } from './offline/local';
import { Cities } from './cities';
import { Presence } from './presence';
import { AccountDialog } from './account';
import { AdminPanel } from './admin';
import { CustomizeDialog } from './customize';
import { ContextMenu } from './context-menu';
import { stableClicks } from './stable-clicks';
import { ResearchPanel } from './research-panel';
import { RankingsPanel } from './rankings-panel';
import { Lobby } from './lobby';
import { Sound, SOUND_GROUPS, type Group } from './sound';
import { Tutorial } from './tutorial';
import { installTooltips } from './tooltip';
import { Notices } from './notices';
import '@fontsource/oswald/400.css';
import '@fontsource/oswald/500.css';
import '@fontsource/oswald/600.css';
import '@fontsource/barlow/400.css';
import '@fontsource/barlow/500.css';
import '@fontsource/barlow/600.css';
import '@fontsource/ibm-plex-mono/400.css';
import '@fontsource/ibm-plex-mono/500.css';
import './styles.css';
import './theme-command.css';
import '@fontsource/exo-2/400.css';
import '@fontsource/exo-2/500.css';
import '@fontsource/exo-2/600.css';
import '@fontsource/exo-2/700.css';
import '@fontsource/exo-2/800.css';
import '@fontsource/exo-2/400-italic.css';
import '@fontsource/jetbrains-mono/400.css';
import '@fontsource/jetbrains-mono/500.css';
import './theme-orbital.css';
import { EconomyPanel } from './economy-panel';
import { MarketPanel } from './market-panel';
import { PoliticsPanel } from './politics-panel';
import { EspionagePanel } from './espionage-panel';
import { RecordsPanel } from './records-panel';
import { MainMenu } from './menu';
import type { NewGame } from '../../shared/settings';
import { HoverCard } from './hover-card';
import { Lenses } from './lenses';
import { diploColours } from './diplo-map';
import { installMinimize } from './minimize';
import { installResizable } from './resizable';
import { installDraggable } from './draggable';
import { installScreens } from './screens';
import { diplomacyPiece, economyPiece, espionagePiece, forcesPiece, marketPiece, politicsPiece, rankingsPiece, recordsPiece, researchPiece } from './screen-pieces';
import { installConfirmKeeper } from './confirm-keeper';
import { WarRoom } from './war-room';
import { EventDialog } from './event-dialog';
import { Manual } from './manual';
import { MusicPlayer } from './music';
import { Forces } from './forces';
import { Models3D } from './models3d';
import { UnitCard } from './unit-card';
import { Game } from './game';
import { LoginDialog } from './login';
import { GameMap } from './map';
import { clearToken, Connection, loadToken, logout, saveToken, serverAvailable } from './net';
import { Political } from './political';
import { Hud, TOPBAR_DEFAULT, TOPBAR_ITEMS, topbarChoice } from './ui';
import { World } from './world';

async function start() {
  const hudRoot = document.getElementById('hud')!;
  // the splash screen while everything loads, then the main menu
  const desktop = navigator.userAgent.includes('Electron');
  let menuPause = (_on: boolean) => {};
  let menuContinue = () => {};
  let menuNewGame = (_game: NewGame) => {};
  let connRef: Connection | null = null;
  let gameRef: Game | null = null;
  let polRef: Political | null = null;
  let hudRef: Hud | null = null;
  let menuManual = () => {};
  let musicRef: MusicPlayer | null = null;
let soundRef: Sound | null = null;
  /** The scenario editor, over the menu: it edits the planet as generated, whatever world is running. */
  const openEditor = async () => {
    const pol = polRef;
    if (!pol) { window.alert('The planet is still loading: try again in a moment.'); return; }
    const raw = await (await fetch(`${ASSET_BASE}world/provinces.json`)).json() as RawWorld;
    // the editor always starts from the generated planet (not a painted one in play)
    const homePol = customPlanet ? await Political.load(`${ASSET_BASE}world`) : pol;
    const homeWorld = customPlanet ? await World.load(`${ASSET_BASE}world`) : world;
    const ed = new ScenarioEditor(homePol, raw, {
      play: (sc) => mainMenu.newGameWith(sc.name),
      close: () => { /* back to the menu */ },
    }, (lat, lon) => homeWorld?.sample(lat, lon).elevation ?? -3000);
    ed.open();
    if (new URLSearchParams(location.search).has('debug')) Object.assign(window, { sovEditor: ed });
  };
  const mainMenu = new MainMenu(hudRoot, {
    offline: OFFLINE, desktop,
    editor: () => void openEditor(),
    continue: () => menuContinue(), newGame: (g) => menuNewGame(g), settings: () => gameRef?.settings, manual: () => menuManual(), pause: (on) => menuPause(on),
    slots: OFFLINE ? (msg) => (connRef as LocalConnection).slots(msg) : undefined,
    lobby: () => (gameRef ? [...gameRef.nations.values()].filter((n) => !n.annexedBy).map((n) => ({ id: n.id, name: polRef?.nations.get(n.id)?.name ?? `Nation ${n.id}`, player: n.player, online: n.online, gdp: gameRef!.economy.get(n.id)?.gdp ?? 0 })) : []),
    claim: (id) => connRef?.claimNation(id),
    mineId: () => gameRef?.mine?.id,
    sfx: { groups: SOUND_GROUPS, get: (g) => soundRef?.levels[g as Group] ?? 0.7, set: (g, v) => soundRef?.setLevel(g as Group, v) },
    topbar: { items: TOPBAR_ITEMS, defaults: TOPBAR_DEFAULT, get: () => topbarChoice(), set: (ids) => hudRef?.setTopbar(ids) },
    music: {
      get level() { return musicRef?.level ?? 0.45; }, get on() { return musicRef?.on ?? false; },
      setLevel: (v) => musicRef?.setLevel(v), toggle: () => musicRef?.toggle(), play: () => musicRef?.play(), pause: () => musicRef?.pause(),
    },
  });
  mainMenu.setProgress('Charting the planet', 0.1);
  let world: World;
  let pol: Political;
  // single player: the world starts first, so the map can be drawn with the scenario it was made with
  let started: Awaited<ReturnType<typeof startWorld>> | null = null;
  let startError: unknown = null;
  try {
    const starting = OFFLINE ? startWorld(ASSET_BASE).catch((e) => { startError = e; return null; }) : Promise.resolve(null);
    let scenario: Scenario | null = null;
    [world, started] = await Promise.all([World.load(`${ASSET_BASE}world`), starting]);
    scenario = started?.scenario ?? null;
    registerScenario(scenario);
    const built = started?.planet;
    if (built) {
      // a painted planet, built by the world's worker: the same grids and outlines drive the map
      const cells = built.width * built.height;
      const counts = Object.fromEntries(BIOME_KEYS.map((b) => [b, 0])) as Record<string, number>;
      for (let i = 0; i < cells; i++) counts[BIOME_KEYS[built.biome[i]]]++;
      world = World.fromArrays({
        seed: built.seed, width: built.width, land_fraction: 1 - counts.ocean / cells, biomes: [...BIOME_KEYS] as never, biome_cells: counts as never,
        imagery_credit: 'A planet painted in the scenario editor', tiles: { max_zoom: 6, tile_size: 256, format: 'jpg' }, lookup: { width: built.width, height: built.height },
      }, built.width, built.height, built.biome, built.elev, built.temp, built.moist);
      useCustomPlanet(built);
      pol = Political.fromData(applyScenario(built.raw, scenario) as never, { grid: built.grid, width: built.width, height: built.height });
    } else pol = await Political.load(`${ASSET_BASE}world`, scenario ? (d) => applyScenario(d as never, scenario) as never : undefined);
    mainMenu.setProgress('Waking the nations', 0.45);
  } catch (err) {
    document.querySelector('.main-menu')?.remove();
    hudRoot.innerHTML = `<div class="panel fatal"><b>The planet has not been generated yet.</b>
      <p>Run <code>npm run world</code> in the project folder, then reload this page.</p>
      <p class="mono">${String((err as Error).message)}</p></div>`;
    return;
  }

  stableClicks(document);
  installTooltips(document);
  const game = new Game();
  let localWorld: Worker | null = null;
  if (OFFLINE) {
    document.body.classList.add('offline');
    try { if (startError || !started) throw startError ?? new Error('The world did not start.'); localWorld = started.worker; } catch (err) {
      document.querySelector('.main-menu')?.remove();
    hudRoot.innerHTML = `<div class="panel fatal"><b>The world could not start in this browser.</b><p class="mono">${String((err as Error).message ?? err)}</p></div>`;
      return;
    }
  }
  const conn = localWorld ? new LocalConnection(game, localWorld) : new Connection(game);
  connRef = conn; gameRef = game; polRef = pol;
  mainMenu.setProgress('Drawing the map', 0.7);
  const gameMap = new GameMap(document.getElementById('map')!, world, pol);
  void gameMap.refreshBorders(); // national borders as the land is held now (a scenario may have moved them)
  let lightsMode = false;
  let devMode = false;
  installTableSort(hudRoot); // click a column heading to sort by it
  let followNight = () => {};

  const select = (lat: number, lon: number, fly = false) => {
    const p = pol.provinceAt(lat, lon);
    gameMap.pin(lat, lon);
    gameMap.select(p?.id ?? null);
    hud.inspect(p, world.sample(lat, lon));
    if (fly) gameMap.map.flyTo({ center: [lon, lat], zoom: Math.max(gameMap.map.getZoom(), 3.6) });
  };

  const signedIn = (token: string) => {
    saveToken(token);
    conn.connect(token);
  };
  let login: LoginDialog;

  const sound = new Sound();
  soundRef = sound;
  let alerts = false;
  try { alerts = localStorage.getItem('sov.alerts') === 'on'; } catch { /* storage blocked */ }
  let tutorial: Tutorial | null = null;
  let citiesRef: Cities | null = null;
  let modelsRef: Models3D | null = null;
  const hud = new Hud(hudRoot, world, pol, game, {
    onMode: (m, opacity) => { if (m === 'diplomatic') gameMap.setDiplomatic(diploColours(game, pol, hud.diploShown)); gameMap.setMode(m, opacity); lightsMode = m === 'lights'; devMode = m === 'development'; if (devMode) gameMap.setDevelopment(allDev(pol, game)); citiesRef?.setSun(sunDir(game.gameNow().getTime())); citiesRef?.setLights(lightsMode); followNight(); },
    onOpacity: (v) => gameMap.setOverlayOpacity(v),
    onBorderStrength: (v) => gameMap.setBorderStrength(v),
    onResource: (key) => gameMap.setResource(key),
    onDiploFilter: (shown) => gameMap.setDiplomatic(diploColours(game, pol, shown)),
    onGrid: (on) => gameMap.setGrid(on),
    onBorders: (on) => gameMap.setBorders(on),
    onLabels: (on) => gameMap.setLabels(on),
    onRivers: (on) => gameMap.setRivers(on),
    onProjection: (p) => gameMap.setProjection(p),
    onRelief: (v) => gameMap.setRelief(v),
    onTilt: (on) => gameMap.setAutoTilt(on),
    onSelectProvince: (id) => {
      const p = pol.provinces.get(id);
      if (p) select(p.label[1], p.label[0], true);
    },
  }, {
    claim: (nation) => conn.send({ t: 'claim', nation }),
    found: (province) => conn.send({ t: 'found', province }),
    release: () => conn.send({ t: 'release' }),
    policy: (policy) => conn.send({ t: 'order', order: { kind: 'policy', policy } }),
    autopilot: (on) => conn.send({ t: 'order', order: { kind: 'autopilot', on } }),
    chat: (text, channel, to) => conn.send({ t: 'chat', text, channel, to }),
    signIn: () => login.open(),
    signOut: () => {
      const token = loadToken();
      conn.stop();
      clearToken();
      if (token) void logout(token);
      game.reset();
      game.setStatus('offline');
    },
    guide: () => tutorial?.start(),
    toggleSound: () => { sound.toggle(); return sound.on; },
    manual: () => manual.toggle(),
    music: () => music.toggle(),
    toggleMarket: () => {
      rankings?.close();
      forces?.close();
      diplomacy?.close();
      research?.close();
      economy.close();
      market.toggle();
      hud.setOpenPanel(market.isOpen ? 'market' : null);
    },
    toggleEconomy: () => {
      market.close();
      rankings?.close();
      forces?.close();
      diplomacy?.close();
      research?.close();
      economy.toggle();
      hud.setOpenPanel(economy.isOpen ? 'economy' : null);
    },
    toggleForces: (view = 'land') => {
      if (!forces) return;
      economy.close();
      market.close();
      diplomacy?.close();
      research?.close();
      rankings?.close();
      forces.toggle(view);
      hud.setOpenPanel(forces.isOpen ? ({ land: 'army', sea: 'navy', air: 'air' } as const)[forces.view] : null);
    },
    worlds: () => void lobby?.open(),
    account: () => account.openChangePassword(),
    customize: () => { const n = game.mine && pol.nations.get(game.mine.id); if (n) customize.open(n, game.me?.achievements ?? []); },
    admin: () => adminPanel?.toggle(),
    report: async (from, text) => {
      const r = await fetch('/api/report', {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${loadToken() ?? ''}` },
        body: JSON.stringify({ target: from, text, reason: 'chat' }),
      });
      if (!r.ok) throw new Error('report failed');
    },
    rally: (province) => conn.send({ t: 'order', order: { kind: 'rally', province } }),
    toggleAlerts: () => {
      alerts = !alerts;
      if (alerts && 'Notification' in window && Notification.permission === 'default') void Notification.requestPermission();
      try { localStorage.setItem('sov.alerts', alerts ? 'on' : 'off'); } catch { /* storage blocked */ }
      return alerts;
    },
    setColorBlind: (on) => {
      document.body.classList.toggle('cb', on);
      gameMap.setColorBlind(on);
      try { localStorage.setItem('sov.cb', on ? 'on' : 'off'); } catch { /* storage blocked */ }
    },
    toggleRankings: () => {
      if (!rankings) return;
      economy.close();
      market.close();
      forces?.close();
      diplomacy?.close();
      research?.close();
      rankings.toggle();
      hud.setOpenPanel(rankings.isOpen ? 'rankings' : null);
    },
    toggleResearch: () => {
      rankings?.close();
      if (!research) return;
      economy.close();
      market.close();
      forces?.close();
      diplomacy?.close();
      research.toggle();
      hud.setOpenPanel(research.isOpen ? 'research' : null);
    },
    toggleRecords: () => {
      const open = !records.isOpen; // decided first: closing the others fires events that close this one too
      rankings?.close(); economy.close(); market.close(); forces?.close(); research?.close(); diplomacy?.close(); politics.close(); espionage.close();
      if (open) { if (!records.isOpen) records.toggle(); } else records.close();
      hud.setOpenPanel(records.isOpen ? 'records' : null);
    },
    toggleEspionage: () => {
      const open = !espionage.isOpen; // decided first: closing the others fires events that close this one too
      rankings?.close(); economy.close(); market.close(); forces?.close(); research?.close(); diplomacy?.close(); politics.close();
      if (open) { if (!espionage.isOpen) espionage.toggle(); } else espionage.close();
      hud.setOpenPanel(espionage.isOpen ? 'espionage' : null);
    },
    togglePolitics: () => {
      const open = !politics.isOpen; // decided first: closing the others fires events that close this one too
      rankings?.close(); economy.close(); market.close(); forces?.close(); research?.close(); diplomacy?.close();
      if (open) { if (!politics.isOpen) politics.toggle(); } else politics.close();
      hud.setOpenPanel(politics.isOpen ? 'politics' : null);
    },
    toggleDiplomacy: () => {
      politics.close();
      if (!diplomacy) return;
      rankings?.close();
      economy.close();
      market.close();
      forces?.close();
      research?.close();
      diplomacy.toggle();
      hud.setOpenPanel(diplomacy.isOpen ? 'diplomacy' : null);
    },
    propose: (target, deal) => conn.send({ t: 'order', order: { kind: 'propose', target, deal } }),
    cancel: (target, pact) => conn.send({ t: 'order', order: { kind: 'cancel', target, pact } }),
    war: (target) => conn.send({ t: 'order', order: { kind: 'war', target } }),
    peace: (target) => conn.send({ t: 'order', order: { kind: 'peace', target } }),
    moveHere: (p) => forces?.moveSelectedTo(p),
    build: (province, building) => conn.send({ t: 'order', order: { kind: 'build', province, building } }),
    missile: (province) => conn.send({ t: 'order', order: { kind: 'missile', province } }),
    nuke: (province) => conn.send({ t: 'order', order: { kind: 'nuke', province } }),
    embargo: (target, on) => conn.send({ t: 'order', order: { kind: 'embargo', target, on } }),
    order: (order) => conn.send({ t: 'order', order }),
    selection: () => forces?.selected.size ?? 0,
    preview: (p) => forces?.preview(p) ?? null,
  });
  hudRef = hud;
  let forces: Forces | null = null;
  let diplomacy: DiplomacyPanel | null = null;
  let research: ResearchPanel | null = null;
  let rankings: RankingsPanel | null = null;
  let lobby: Lobby | null = null;
  const market = new MarketPanel(hudRoot, game, pol);
  const tradeMenu = new TradeMenu(hudRoot, game, pol, (target, deal) => conn.send({ t: 'order', order: { kind: 'propose', target, deal } }));
  market.onTrade = (good, x, y) => tradeMenu.open(good, x, y);
  const politics = new PoliticsPanel(hudRoot, game, pol, (order) => conn.send({ t: 'order', order }));
  const espionage = new EspionagePanel(hudRoot, game, pol, (order) => conn.send({ t: 'order', order }));
  const records = new RecordsPanel(hudRoot, game, pol);
  const hoverCard = new HoverCard(hudRoot, game, pol);
  let roadTool: RoadTool | undefined;
  const lenses = new Lenses(hudRoot, game, pol, (order) => conn.send({ t: 'order', order }), {
    build: () => buildMode.start(),
    roads: () => roadTool?.start(),
    go: (id) => flyToProvince(id),
    buildAt: (id) => { lenses.toggle('eco'); buildAt(id); },
  });
  const buildMode = new BuildMode(hudRoot, game, pol, {
    build: (province, building) => { conn.send({ t: 'order', order: { kind: 'build', province, building } }); sound.play('confirm'); },
    back: () => lenses.show('eco'),
    roads: () => roadTool?.start(),
  });
  // the diplomatic map follows wars, treaties and opinion as they change
  let diploStamp = '';
  game.on((c) => {
    if (gameMap.mode !== 'diplomatic' || !(c.has('war') || c.has('mine') || c.has('nations'))) return;
    const cols = diploColours(game, pol, hud.diploShown);
    const stamp = JSON.stringify([...cols]);
    if (stamp !== diploStamp) { diploStamp = stamp; gameMap.setDiplomatic(cols); }
  });
  installMinimize(hudRoot);
  installConfirmKeeper(document.body);
  queueMicrotask(() => { installResizable(hudRoot); installDraggable(hudRoot); }); // after the windows exist
  // the left-hand tabs open as full Orbital screens, each with a working centrepiece
  // a research branch in a window of its own, opened from the pie
  const branchWindow = new BranchWindow(hudRoot, game, {
    research: (tech) => conn.send({ t: 'order', order: { kind: 'research', tech } }),
    queue: (tech) => conn.send({ t: 'order', order: { kind: 'research_queue', tech } }),
    unqueue: (tech) => conn.send({ t: 'order', order: { kind: 'research_queue', tech, remove: true } }),
  });
  queueMicrotask(() => installScreens(hudRoot, [
    { sel: '.econ-window:not(.market-window):not(.diplo-window):not(.spy-window):not(.forces-window):not(.politics-window):not(.research-window):not(.rankings-window):not(.records-window):not(.admin-window)', make: () => economyPiece(game) },
    { sel: '.market-window', make: () => marketPiece(game) },
    { sel: '.forces-window', make: () => forcesPiece(game, () => forces?.view ?? 'land') },
    { sel: '.diplo-window', make: () => diplomacyPiece(diplomacy!.globe, () => diplomacy?.focused ?? null) },
    { sel: '.politics-window', make: () => politicsPiece(game, pol) },
    { sel: '.spy-window', make: () => espionagePiece(game, pol) },
    { sel: '.research-window', make: () => researchPiece(game, (b) => branchWindow.open(b)) },
    { sel: '.rankings-window', make: () => rankingsPiece(game, pol) },
    { sel: '.records-window', make: () => recordsPiece(game, pol) },
  ], (open) => sound.play(open ? 'open' : 'close')));
  const warRoom = new WarRoom(hudRoot, game, pol, (order) => conn.send({ t: 'order', order }));
  const eventDialog = new EventDialog(hudRoot, game, pol, (order) => conn.send({ t: 'order', order }));
  eventDialog.onShow = () => sound.play('alert');
  eventDialog.onWaiting = (key) => { sound.play('alert'); hud.toast(`A decision awaits: ${EVENTS[key]?.title ?? 'an event'} · click the alert icon at the top`); };
  const music = new MusicPlayer(hudRoot, ASSET_BASE, () => hudRoot.querySelector('[data-act="music"]'));
  musicRef = music;
  const manual = new Manual(hudRoot, { go: (target) => go(target) });
  // every data-go link outside the manual (province panel, market, diplomacy...) goes through the same router
  hudRoot.addEventListener('click', (e) => {
    const l = (e.target as HTMLElement).closest<HTMLElement>('[data-go]');
    if (!l) return;
    e.preventDefault();
    // a nation's name, outside its own diplomacy page: a quick card about it, not a jump
    const [k, id] = l.dataset.go!.split(':');
    if ((k === 'nation' || (k === 'diplo' && !l.closest('.diplo-window'))) && pol.nations.has(Number(id))) {
      nationCard.show(Number(id), (e as MouseEvent).clientX, (e as MouseEvent).clientY);
      return;
    }
    go(l.dataset.go!);
  });
  const glow = (el: HTMLElement | null | undefined) => {
    if (!el) return;
    el.scrollIntoView({ block: 'center', behavior: 'smooth' }); el.classList.add('glow'); setTimeout(() => el.classList.remove('glow'), 2400);
  };
  const nationCard = new NationCard(hudRoot, game, pol, {
    zoom: (id) => { const n = pol.nations.get(id); const p = n && pol.provinces.get(n.capital); if (p) select(p.label[1], p.label[0], true); },
    diplomacy: (id) => go(`diplo:${id}`),
  });
  const lastPointer: [number, number] = [innerWidth / 2, innerHeight / 2];
  window.addEventListener('pointerdown', (e) => { lastPointer[0] = e.clientX; lastPointer[1] = e.clientY; }, true);
  function go(target: string) {
      const [kind, a, b] = target.split(':');
      const module = (id: string) => { if (!hudRoot.querySelector(`.left [data-module="${id}"].active`)) hudRoot.querySelector<HTMLElement>(`.left [data-module="${id}"]`)?.click(); };
      if (kind === 'module') module(a);
      else if (kind === 'market') {
        module('market');
        market.show(a === 'world' ? 'world' : 'local', b as never);
      } else if (kind === 'mode') {
        hudRoot.querySelector<HTMLInputElement>(`input[name="mode"][value="${a}"]`)?.click();
      } else if (kind === 'view') {
        hud.setDrawer(true); // the View settings live in the map drawer
        // show the setting on the left: scroll to it and make it glow for a moment
        const el = hudRoot.querySelector<HTMLElement>(`#${a}`)?.closest<HTMLElement>('label, .slider');
        if (el) { el.scrollIntoView({ block: 'center', behavior: 'smooth' }); el.classList.add('glow'); setTimeout(() => el.classList.remove('glow'), 2400); }
      } else if (kind === 'do') {
        if (a === 'keys') shortcuts.hidden = false;
        else if (a === 'guide') tutorial?.start();
        else if (a === 'music') music.toggle();
        else if (a === 'notices') { const h = hudRoot.querySelector<HTMLElement>('.notices-head'); if (h?.getAttribute('aria-expanded') === 'false') h.click(); }
        else if (a === 'capital') { const n = game.mine && pol.nations.get(game.mine.id); const p = n && pol.provinces.get(n.capital); if (p) select(p.label[1], p.label[0], true); }
      } else if (kind === 'side') {
        hud.setLeftCollapsed(false);
        glow(hudRoot.querySelector<HTMLElement>(`#${a}`)?.closest<HTMLElement>('.slider, .seg, label') ?? null);
      } else if (kind === 'econ') {
        if (!economy.isOpen) module('economy');
        setTimeout(() => glow(hudRoot.querySelector<HTMLElement>(`#${a}`)?.closest<HTMLElement>('label, .slider, .budget-row, div') ?? null), 60);
      } else if (kind === 'nation') {
        const n = pol.nations.get(Number(a)); const p = n && pol.provinces.get(n.capital); if (p) select(p.label[1], p.label[0], true);
      } else if (kind === 'diplo') {
        if (!diplomacy?.isOpen) module('diplomacy');
        diplomacy?.focus(Number(a));
      } else if (kind === 'build') buildAt(Number(a));
      else if (kind === 'manual') manual.open(a);
      else if (kind === 'war') warRoom.declare(Number(a));
      else if (kind === 'peacecon') warRoom.peace(Number(a));
      else if (kind === 'event') eventDialog.open();
      else if (kind === 'politics') { if (!politics?.isOpen) module('politics'); if (a) politics?.focus(a); }
  }
  const economy = new EconomyPanel(hudRoot, game, pol, {
    budget: (budget) => conn.send({ t: 'order', order: { kind: 'budget', budget } }),
    tax: (tax) => conn.send({ t: 'order', order: { kind: 'policy', policy: { tax } } }),
    borders: (open) => conn.send({ t: 'order', order: { kind: 'borders', open } }),
    buildAt: (id) => buildAt(id),
    showProvince: (id) => { economy.close(); hud.setOpenPanel(null); flyToProvince(id); },
    megaproject: (id) => conn.send({ t: 'order', order: { kind: 'megaproject', id } }),
    goToNation: (id) => nationCard.show(id, lastPointer[0], lastPointer[1]),
  });
  document.addEventListener('economy-closed', () => hud.setOpenPanel(null));
  document.addEventListener('market-closed', () => hud.setOpenPanel(null));
  document.addEventListener('open-market', () => { if (!market.isOpen) hudRoot.querySelector<HTMLElement>('.left [data-module="market"]')?.click(); });
  document.addEventListener('forces-closed', () => hud.setOpenPanel(null));
  document.addEventListener('diplomacy-closed', () => hud.setOpenPanel(null));
  document.addEventListener('research-closed', () => hud.setOpenPanel(null));
  document.addEventListener('rankings-closed', () => hud.setOpenPanel(null));
  document.addEventListener('politics-closed', () => hud.setOpenPanel(null));
  document.addEventListener('espionage-closed', () => hud.setOpenPanel(null));
  document.addEventListener('records-closed', () => hud.setOpenPanel(null));
  { // opening any other window closes Politics
    const setOpen = hud.setOpenPanel.bind(hud);
    hud.setOpenPanel = (panel) => { if (panel !== 'politics') politics.close(); if (panel !== 'espionage') espionage.close(); if (panel !== 'records') records.close(); setOpen(panel); };
  }
  lobby = new Lobby(hudRoot);
  rankings = new RankingsPanel(hudRoot, game, pol, {
    goToNation: (id) => nationCard.show(id, lastPointer[0], lastPointer[1]),
    showTerritory: (frame) => {
      const live = new Map(Object.entries(game.war.occupied).map(([p, n]) => [Number(p), n]));
      if (!frame) { gameMap.setOccupied(live, true); return; }
      // colour each province by who held it then (owner by treaty, or occupier), relative to today's map
      const shown = new Map<number, number>();
      for (const [id, orig] of pol.original) {
        const then = frame.x[id] ?? frame.o[id] ?? orig;
        if (then !== pol.provinces.get(id)?.nation) shown.set(id, then);
      }
      gameMap.setOccupied(shown, true);
    },
  });
  hud.setSound(sound.on);
  try { if (localStorage.getItem('sov.leftFolded') === '1') hud.setLeftCollapsed(true); } catch { /* storage blocked */ }
  {
    const b = hudRoot.querySelector<HTMLElement>('#alertsBtn');
    if (b) { b.textContent = alerts ? 'Alerts on' : 'Alerts off'; b.setAttribute('aria-pressed', String(alerts)); }
    let cb = false;
    try { cb = localStorage.getItem('sov.cb') === 'on'; } catch { /* storage blocked */ }
    if (cb) { document.body.classList.add('cb'); gameMap.setColorBlind(true); (hudRoot.querySelector('#colorBlind') as HTMLInputElement | null)?.setAttribute('checked', ''); }
  }
  // keyboard shortcuts (ignored while typing)
  const keys: Record<string, string> = { e: 'economy', x: 'market', f: 'army', n: 'navy', b: 'air', p: 'diplomacy', o: 'politics', j: 'espionage', v: 'records', r: 'research', k: 'rankings', m: 'map' };
  document.addEventListener('keydown', (ev) => {
    if (ev.ctrlKey || ev.metaKey || ev.altKey || (ev.target as HTMLElement).closest('input:not([type=checkbox]):not([type=radio]):not([type=range]), select, textarea')) return;
    const mod = keys[ev.key.toLowerCase()];
    if (mod) { hudRoot.querySelector<HTMLElement>(`[data-module="${mod}"]`)?.click(); ev.preventDefault(); }
    else if (ev.key.toLowerCase() === 'c') hudRoot.querySelector<HTMLElement>('[data-open="chat"]')?.click();
    else if (ev.key.toLowerCase() === 'g') tutorial?.start();
    else if (ev.key.toLowerCase() === 'i' && !document.querySelector('.unit-card:not([hidden])')) manual.toggle(); // with units selected, I is the naval invasion
    else if (ev.key === 'Home') go('do:capital'); // back to my nation
    else if (ev.key === '?') shortcuts.hidden = !shortcuts.hidden;
    else if (ev.key === 'Escape' && ![economy.isOpen, market.isOpen, forces?.isOpen, diplomacy?.isOpen, research?.isOpen, rankings?.isOpen, politics.isOpen, espionage.isOpen, records.isOpen, !shortcuts.hidden].some(Boolean) && !(forces?.selected.size)
      && !document.querySelector('.unit-card:not([hidden]), .music-panel:not([hidden]), .manual-backdrop:not([hidden])')) mainMenu.open(); // nothing to close: the main menu
    else if (ev.key === 'Escape') { shortcuts.hidden = true; economy.close(); market.close(); forces?.close(); diplomacy?.close(); research?.close(); rankings?.close(); politics.close(); espionage.close(); records.close(); hud.setOpenPanel(null); }
  });
  const shortcuts = document.createElement('section');
  shortcuts.className = 'panel shortcuts';
  shortcuts.hidden = true;
  shortcuts.setAttribute('aria-label', 'Keyboard shortcuts');
  shortcuts.innerHTML = `<span class="label">KEYBOARD</span><dl>
    <dt>W A S D</dt><dd>Move the camera (Shift: faster)</dd><dt>E</dt><dd>Economy</dd><dt>X</dt><dd>Market</dd><dt>F</dt><dd>Ground forces</dd><dt>N</dt><dd>Naval ops</dd><dt>B</dt><dd>Air command</dd><dt>P</dt><dd>Diplomacy</dd><dt>O</dt><dd>Politics</dd><dt>J</dt><dd>Espionage</dd><dt>V</dt><dd>Records: ledger and log</dd><dt>Space</dt><dd>Pause (single player)</dd><dt>R</dt><dd>Research &amp; government</dd>
    <dt>K</dt><dd>Rankings</dd><dt>M</dt><dd>Map (close windows)</dd><dt>C</dt><dd>Chat</dd><dt>G</dt><dd>Guide</dd><dt>I</dt><dd>Manual</dd>
    <dt>Q</dt><dd>Selected units: give an order, then click a province</dd><dt>H T L U</dt><dd>Selected units: halt, go to, appoint a general, stand down aircraft</dd><dt>Tab</dt><dd>Next army, fleet or air wing (Shift: back)</dd><dt>Esc</dt><dd>Cancel an order, close windows, clear selection</dd><dt>Arrows, + −</dt><dd>Pan and zoom (map focused)</dd><dt>?</dt><dd>This list</dd></dl>`;
  hudRoot.appendChild(shortcuts);
  hudRoot.addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    if (t.closest('[role="tab"], .mk-tabs button, .seg button, [data-lens]')) sound.play('tab');
    else if (t.closest('.claim.primary, .chip, .col, .tick')) sound.play('confirm');
    else if (t.closest('.module, .claim, [data-r], [data-d], .piece button')) sound.play('click');
  });
  hudRoot.addEventListener('change', (e) => { if ((e.target as HTMLInputElement).type === 'checkbox') sound.play('toggle'); });
  // a press on a button that cannot be used right now
  hudRoot.addEventListener('pointerdown', (e) => { if ((e.target as HTMLElement).closest('button:disabled, .claim[disabled]')) sound.play('error'); });
  hudRoot.addEventListener('pointerover', (e) => {
    const t = e.target as Element;
    if (t.closest('.left .module')) sound.play('hover');
    else if (t.closest('.econ-piece .seg, .econ-piece .tax')) sound.play('ring', 0.7); // the Economy rings
  });
  // phones: picking a module closes the menu sheet
  hudRoot.addEventListener('click', (e) => { if ((e.target as HTMLElement).closest('[data-module]')) document.body.classList.remove('show-left'); });
  tutorial = new Tutorial(hudRoot);
  game.on((c) => { if (c.has('me') && game.me) tutorial?.maybeStart(); }); // first visit: after signing in
  research = new ResearchPanel(hudRoot, game, pol, {
    research: (tech) => conn.send({ t: 'order', order: { kind: 'research', tech } }),
    queue: (tech, remove) => conn.send({ t: 'order', order: { kind: 'research_queue', tech, remove } }),
    auto: (on, weights) => conn.send({ t: 'order', order: { kind: 'research_auto', on, weights } }),
    government: (government) => conn.send({ t: 'order', order: { kind: 'government', government } }),
    propaganda: (mode, target) => conn.send({ t: 'order', order: { kind: 'propaganda', mode, target } }),
  });
  diplomacy = new DiplomacyPanel(hudRoot, game, pol, {
    propose: (target, deal) => conn.send({ t: 'order', order: { kind: 'propose', target, deal } }),
    answer: (from, deal, accept) => conn.send({ t: 'order', order: { kind: 'answer', from, deal, accept } }),
    cancel: (target, pact) => conn.send({ t: 'order', order: { kind: 'cancel', target, pact } }),
    order: (order) => conn.send({ t: 'order', order }),
    goToNation: (id) => {
      const n = pol.nations.get(id);
      const p = n && pol.provinces.get(n.capital);
      if (p) select(p.label[1], p.label[0], true);
    },
  });
  const afterAuth = (r: AuthResponse) => { signedIn(r.token); if (r.recovery) account.showRecovery(r.recovery); };
  const account = new AccountDialog(hudRoot, (r) => { conn.stop(); signedIn(r.token); });
  login = new LoginDialog(hudRoot, afterAuth, (name) => account.openRecover(name));
  const adminPanel: AdminPanel | null = new AdminPanel(hudRoot, pol);
  const customize = new CustomizeDialog(hudRoot, (order) => conn.send({ t: 'order', order }));
  conn.onAuthFailed = () => login.open();

  await gameMap.ready();
  const cities = new Cities(gameMap.map, pol, game);
  citiesRef = cities;
  const presence = new Presence(gameMap.map, game, pol);
  presence.routedLanes = true;
  const shipping = new Shipping(gameMap.map, game, pol);
  // the sea up close (whitecaps, sea life); the day and night shading was removed: at game
  // speed the night side swept round the globe several times a minute and read as blinking
  const scenes = new ProvinceScenes(gameMap.map);
  new Seas(gameMap.map, pol, scenes);
  new Capitals(gameMap.map, game, pol);
  // thunder you hear: lightning over your own land, a moment after the flash
  presence.onThunder = (lon, lat) => {
    if (game.mine && pol.provinceAt(lat, lon)?.nation === game.mine.id) setTimeout(() => sound.play('thunder'), 400 + Math.random() * 1600);
  };
  game.on((c) => { if (c.has('economy') && gameMap.mode === 'lights') cities.setLights(true); });
  // (the command-room loop of computer noise was removed: it beeped through every game)
  gameMap.setMode('political', hud.strength('political'));
  if (hud.borderStrength !== 100) gameMap.setBorderStrength(hud.borderStrength / 100);
  gameMap.addNationLabels();
  /** Browser notifications while the tab is in the background (opt-in). */
  const notify = (title: string, body: string) => {
    if (!alerts || !document.hidden || !('Notification' in window) || Notification.permission !== 'granted') return;
    try { new Notification(title, { body, tag: 'sovereign' }); } catch { /* not allowed here */ }
  };
  const notices = new Notices(hudRoot, game, pol, sound, {
    openModule: (id) => { if (!hudRoot.querySelector(`.left [data-module="${id}"].active`)) hudRoot.querySelector<HTMLElement>(`.left [data-module="${id}"]`)?.click(); },
    goToNation: (id) => { const n = pol.nations.get(id); const p = n && pol.provinces.get(n.capital); if (p) select(p.label[1], p.label[0], true); },
    goToProvince: (id) => { const p = pol.provinces.get(id); if (p) select(p.label[1], p.label[0], true); },
  }, notify);
  game.on((c) => {
    if (c.has('nations')) {
      for (const id of pol.addBorn(game.nations.values())) gameMap.addNationLabel(id);
      const renamed = pol.applyCustom(game.nations.values());
      if (renamed.length) gameMap.refreshNations(renamed);
    }
    if (c.has('nations') || c.has('mine') || c.has('status')) {
      gameMap.setControllers(new Set(game.humanNations().map((n) => n.id)), game.mine?.id ?? null);
    }
    if (c.has('economy')) {
      gameMap.setWealth(new Map([...game.economy.values()].map((e) => [e.id, e.gdppc])));
      if (devMode) gameMap.setDevelopment(allDev(pol, game));
    }
    // news about our own nation: the Notices list plays its sounds and raises alerts
    if (c.has('war') && game.mine) {
      const me = game.mine.id;
      const mineAt = game.war.battles.filter((p) => game.units.some((u) => u.nation === me && u.province === p));
      if (mineAt.length) {
        const here = game.units.filter((u) => u.nation === me && mineAt.includes(u.province));
        if (here.some((u) => domainOf(u.type) === 'air')) sound.play('air_strike');
        if (mineAt.some((p) => pol.provinces.get(p)?.kind === 'sea')) sound.play('naval_gun');
        if (mineAt.some((p) => pol.provinces.get(p)?.kind === 'land')) { sound.play('battle'); sound.play('smallarms', 0.7); }
      } else if (game.war.battles.length && game.war.wars.some((w) => w.a === me || w.b === me)) sound.play('distant_blast', 0.5);
      // unrest in your land: the crowd murmurs under the game
      const unrest = Object.entries(game.war.unrest).filter(([p, v]) => v > 30 && pol.provinces.get(Number(p))?.nation === me).length;
      sound.loop('amb_crowd', unrest ? Math.min(0.9, 0.35 + unrest * 0.08) : 0);
      // rain while a storm sits over your land
      const myStorm = game.war.storms.some((s) => pol.provinceAt(s.lat, s.lon)?.nation === me);
      sound.loop('amb_rain', myStorm ? 0.8 : 0);
    }
    if (c.has('war')) {
      const moved = pol.transfer(game.war.owners); // borders changed by treaty
      if (moved) void gameMap.refreshBorders();
      gameMap.setOccupied(new Map(Object.entries(game.war.occupied).map(([p, n]) => [Number(p), n])), moved);
    }
  });
  eventDialog.onChoose = () => { sound.play('deal_signed'); notices.quietUntil = performance.now() + 4000; }; // a stamp, then the outcome arrives quietly
  const map = gameMap.map;
  roadTool = new RoadTool(hudRoot, map, game, pol, {
    build: (path, pts) => { conn.send({ t: 'order', order: { kind: 'road', path, pts } }); sound.play('confirm'); },
    back: () => lenses.show('eco'),
  });
  // ?debug in the address: expose the map and game state for tests and troubleshooting
  if (new URLSearchParams(location.search).has('debug')) Object.assign(window, { sovDebug: { map, pol, game } });
  const goTo = (id: number) => {
    const p = pol.provinces.get(id);
    if (p) select(p.label[1], p.label[0], true);
  };
  forces = new Forces(map, game, pol, hudRoot, {
    move: (units, to) => conn.send({ t: 'order', order: { kind: 'move', units, to } }),
    halt: (units) => conn.send({ t: 'order', order: { kind: 'halt', units } }),
    mission: (units, mission) => conn.send({ t: 'order', order: { kind: 'mission', units, mission } }),
    recruit: (unit) => conn.send({ t: 'order', order: { kind: 'recruit', unit } }),
    peace: (target) => conn.send({ t: 'order', order: { kind: 'peace', target } }),
    general: (unit) => conn.send({ t: 'order', order: { kind: 'general', unit } }),
    warhead: () => conn.send({ t: 'order', order: { kind: 'warhead' } }),
    satellite: () => conn.send({ t: 'order', order: { kind: 'satellite' } }),
    goToProvince: goTo,
  });
  const card = new UnitCard(hudRoot, map, game, pol, forces, {
    halt: (units) => conn.send({ t: 'order', order: { kind: 'halt', units } }),
    standDown: (units) => conn.send({ t: 'order', order: { kind: 'mission', units, mission: null } }),
    general: (unit) => conn.send({ t: 'order', order: { kind: 'general', unit } }),
    invade: (units, to) => conn.send({ t: 'order', order: { kind: 'invade', units, to } }),
    toast: (text) => hud.toast(text),
  });
  forces.onSelectionChange = () => { hud.refreshSelection(); card.render(); };
  // 3D troops, cities and buildings once zoomed in; counters float above their models
  const models = new Models3D(map, game, pol, forces, cities.shapes);
  modelsRef = models;
  gameMap.clock = () => game.gameNow().getTime();
  // the night lights map keeps to the night side, and follows the sun round
  followNight = () => {
    const sun = sunDir(gameRef ? gameRef.gameNow().getTime() : Date.now());
    const c = gameMap.map.getCenter();
    modelsRef?.setNight(lightsMode && nightness(sunHeight(sun, c.lat, c.lng)) > 0.5); // 3D lighting: night where you are looking
    if (!lightsMode) return;
    gameMap.refreshNight();
    citiesRef?.setSun(sun);
  };
  window.setInterval(followNight, 3000);
  gameMap.map.on('moveend', (e) => { if (lightsMode && !(e as { keyPan?: boolean }).keyPan) followNight(); });
  models.weather = () => ({ clouds: presence.clouds, flashes: presence.flashes, rainFrame: presence.rainFrame });
  models.brightness = (nation) => cities.brightness(nation);
  models.onSize = (px) => { forces?.setLift(px ? px * 0.8 + 12 : 0); map.setLayoutProperty('buildings', 'visibility', px && models3dOn ? 'none' : 'visible'); };
  let models3dOn = true;
  try { models3dOn = localStorage.getItem('sov.models') !== 'off'; } catch { /* storage blocked */ }
  map.addLayer(models);
  if (new URLSearchParams(location.search).has('debug')) Object.assign(window, { sovDebug: { map, pol, game, models, shipping } });
  models.setEnabled(models3dOn);
  hud.onModels = (on) => {
    models3dOn = on;
    models.setEnabled(on);
    try { localStorage.setItem('sov.models', on ? 'on' : 'off'); } catch { /* storage blocked */ }
  };
  hud.setModels(models3dOn);
  const goToProvince = (p: { label: [number, number] }) => select(p.label[1], p.label[0], true);
  /** Select a province and fly in close enough to see the works there. */
  const flyToProvince = (id: number) => {
    const p = pol.provinces.get(id);
    if (!p) return;
    select(p.label[1], p.label[0]);
    gameMap.map.flyTo({ center: p.label, zoom: Math.max(gameMap.map.getZoom(), 6.2) });
  };
  const buildAt = (id: number) => {
    const p = pol.provinces.get(id);
    if (!p) return;
    economy.close(); hud.setOpenPanel(null);
    goToProvince(p);
    setTimeout(() => document.querySelector('#inspector .build-list, #inspector [data-act="build"]')?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 300);
  };
  const menu = new ContextMenu(hudRoot, game, pol, {
    inspect: (p) => goToProvince(p),
    build: (p) => buildAt(p.id),
    rally: (p) => conn.send({ t: 'order', order: { kind: 'rally', province: game.mine?.mil?.rally === p.id ? null : p.id } }),
    selectUnits: (p) => forces?.selectAt(p.id),
    openModule: (id) => {
      const already = hudRoot.querySelector(`[data-module="${id}"].active`);
      if (!already) hudRoot.querySelector<HTMLElement>(`[data-module="${id}"]`)?.click();
    },
  });
  // right-click moves the selected units; Escape clears the selection
  let press: { timer: number; x: number; y: number } | null = null;
  let pressedAt = 0; // a long press already gave this order (some phones also send a right-click)
  const ordered = (p: { id: number; name: string }) => {
    const n = forces?.selected.size ?? 0;
    const r = forces?.preview(p.id);
    forces?.orderAt(p.id);
    sound.play('order_ack');
    if (game.units.some((u) => forces?.selected.has(u.id) && (u.type === 'special_forces' || u.type === 'marines'))) sound.play('helicopter', 0.6);
    hud.toast(r ? `${n} unit${n > 1 ? 's' : ''} ordered to ${p.name} · about ${Math.max(1, Math.round(r.days))} days` : `Orders sent to ${n} unit${n > 1 ? 's' : ''}: ${p.name}`);
  };
  map.on('contextmenu', (e) => {
    e.preventDefault();
    if (!forces?.selected.size) {
      // nothing selected: a menu of what to do here
      const p = pol.provinceAt(e.lngLat.lat, e.lngLat.wrap().lng);
      const ev = e.originalEvent as MouseEvent;
      if (p) menu.open(p, ev.clientX, ev.clientY);
      return;
    }
    if (Date.now() - pressedAt < 1500) return;
    pressedAt = Date.now();
    if (press) { window.clearTimeout(press.timer); press = null; } // the phone's own long-press menu got here first
    const p = pol.provinceAt(e.lngLat.lat, e.lngLat.wrap().lng);
    if (p) ordered(p); // land or sea: troops and ships move, aircraft fly a mission
  });
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape') forces?.clearSelection(); });
  // touch screens have no right-click: a long press gives the order instead
  map.on('touchstart', (e) => {
    if (press) window.clearTimeout(press.timer);
    press = null;
    if (e.points.length !== 1) return;
    const at = e.lngLat, pt = e.point;
    press = {
      x: pt.x, y: pt.y,
      timer: window.setTimeout(() => {
        press = null;
        const p = pol.provinceAt(at.lat, at.wrap().lng);
        if (!p || !forces || Date.now() - pressedAt <= 1500) return;
        pressedAt = Date.now();
        navigator.vibrate?.(30);
        if (forces.selected.size) ordered(p);
        else menu.open(p, (e.originalEvent as TouchEvent).touches?.[0]?.clientX ?? pt.x, (e.originalEvent as TouchEvent).touches?.[0]?.clientY ?? pt.y);
      }, 550),
    };
  });
  map.on('touchmove', (e) => { if (press && Math.hypot(e.point.x - press.x, e.point.y - press.y) > 12) { window.clearTimeout(press.timer); press = null; } });
  map.on('touchend', () => { if (press) { window.clearTimeout(press.timer); press = null; } });
  map.on('mousemove', (e) => {
    const lat = e.lngLat.lat, lon = e.lngLat.wrap().lng;
    const prov = pol.provinceAt(lat, lon);
    hud.hover(world.sample(lat, lon), prov);
    const r = map.getCanvas().getBoundingClientRect();
    hoverCard.move(prov, r.left + e.point.x, r.top + e.point.y);
  });
  map.on('mouseout', () => { hud.hover(null); hoverCard.hide(); });
  map.on('movestart', () => hoverCard.hide());
  let lastMoodSound = -Infinity;
  map.on('click', (e) => {
    if (roadTool?.active) return; // the road tool works on press and drag
    // a hurricane: its card (the click goes no further)
    const storm = presence.hurricaneAt(e.lngLat.wrap().lng, e.lngLat.lat);
    if (storm) { const r = map.getCanvas().getBoundingClientRect(); presence.showHurricane(storm, r.left + e.point.x, r.top + e.point.y); return; }
    // build mode: the click picks a province to build in
    if (buildMode.active) {
      const r = map.getCanvas().getBoundingClientRect();
      buildMode.click(pol.provinceAt(e.lngLat.lat, e.lngLat.wrap().lng) ?? null, r.left + e.point.x, r.top + e.point.y);
      return;
    }
    // an armed order (Q on the command card) goes where you click
    if (card.mapClick(pol.provinceAt(e.lngLat.lat, e.lngLat.wrap().lng) ?? null)) return;
    // a click on a 3D model: troops select their stack, a building opens its province
    const hit = models.pick(e.point.x, e.point.y);
    if (hit?.kind === 'stack') { forces?.clickStack(hit.key, (e.originalEvent as MouseEvent).shiftKey); return; }
    if (hit?.kind === 'building') { const p = pol.provinces.get(hit.province); if (p) select(p.label[1], p.label[0]); return; }
    select(e.lngLat.lat, e.lngLat.wrap().lng);
    // the province's own sound, and a little scene of it on the map
    const clicked = pol.provinceAt(e.lngLat.lat, e.lngLat.wrap().lng);
    if (clicked) {
      const capitals = new Set([...pol.nations.values()].map((n) => n.capital));
      const mood = provinceMood(clicked, game, capitals.has(clicked.id));
      // the sound only now and then: about one click in five, and never twice within half a minute
      if (performance.now() - lastMoodSound > 30_000 && Math.random() < 0.2) { lastMoodSound = performance.now(); sound.play(mood.cue, 0.8); }
      scenes.play(mood.scene, e.lngLat.wrap().lng, e.lngLat.lat);
    }
  });

  // the main menu: the globe turns slowly behind it; single player pauses while it is open
  menuManual = () => manual.open();
  menuContinue = () => {};
  // Space pauses single player; the menu pauses too, and leaving it keeps a pause you asked for
  let userPaused = false;
  const pauseBadge = document.createElement('div');
  pauseBadge.className = 'pause-badge';
  pauseBadge.textContent = 'PAUSED · Space to resume';
  pauseBadge.hidden = true;
  hudRoot.appendChild(pauseBadge);
  menuPause = (on) => localWorld?.postMessage({ t: 'pause', on: on || userPaused });
  const togglePause = () => {
    userPaused = !userPaused;
    pauseBadge.hidden = !userPaused;
    localWorld?.postMessage({ t: 'pause', on: userPaused });
    const b = hudRoot.querySelector<HTMLElement>('[data-act="pause"]');
    if (b) { b.setAttribute('aria-pressed', String(userPaused)); b.innerHTML = art(userPaused ? 'play' : 'pause'); }
  };
  hudRoot.addEventListener('click', (e) => { if (localWorld && (e.target as HTMLElement).closest('[data-act="pause"]')) togglePause(); });
  menuNewGame = (g) => (conn as LocalConnection).newGame(g);
  document.addEventListener('keydown', (ev) => {
    if (ev.key !== ' ' || mainMenu.isOpen || (ev.target as HTMLElement).closest('input, select, textarea, button')) return;
    ev.preventDefault();
    if (localWorld) togglePause();
    else if (game.mine) conn.send({ t: 'order', order: { kind: 'pause_vote', on: !game.mine.pause?.mine } });
  });
  // shared worlds: show the pause vote
  game.on((c) => {
    if (localWorld || !c.has('mine')) return;
    const p = game.mine?.pause;
    pauseBadge.hidden = !p || (!p.paused && p.votes === 0);
    if (p) pauseBadge.textContent = p.paused ? 'PAUSED · every leader agreed · Space to resume' : `PAUSE VOTE ${p.votes} OF ${p.needed}${p.mine ? ' · you voted' : ' · Space to vote'}`;
  });
  hudRoot.addEventListener('click', (e) => { if ((e.target as HTMLElement).closest('[data-act="mainmenu"]')) mainMenu.open(); });
  {
    let last = performance.now();
    const spin = (t: number) => {
      const dt = Math.min(100, t - last); last = t;
      if (mainMenu.isOpen && !map.isMoving()) { const c = map.getCenter(); map.setCenter([c.lng + dt * 0.0016, c.lat]); }
      requestAnimationFrame(spin);
    };
    requestAnimationFrame(spin);
  }
  // join the world if a server is running; otherwise stay in offline preview
  if (localWorld) {
    conn.connect('local');
    localWorld.postMessage({ t: 'pause', on: true }); // the world waits for the player to leave the menu
    const w = localWorld;
    hudRoot.addEventListener('click', (e) => {
      const b = (e.target as HTMLElement).closest<HTMLElement>('[data-act="speed"]');
      if (b) w.postMessage({ t: 'speed', x: Number(b.dataset.x) });
    });
    hudRoot.addEventListener('click', (e) => {
      const b = (e.target as HTMLElement).closest<HTMLElement>('[data-act="newgame"]');
      if (!b) return;
      mainMenu.open('newgame'); // the create-game screen: map, mode, nation and rules
    });
  } else if (await serverAvailable()) {
    const token = loadToken();
    if (token) signedIn(token);
    else login.open();
  }
  document.body.classList.add('menu-open');
  // ready once the map has its style (tiles keep streaming in behind the menu)
  if (map.isStyleLoaded()) mainMenu.setReady();
  else { map.once('load', () => mainMenu.setReady()); window.setTimeout(() => mainMenu.setReady(), 8000); }
}

start();
