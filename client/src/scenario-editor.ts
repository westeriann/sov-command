// The scenario editor, opened from the main menu: a flat map of the planet to
// paint borders on, and three tabs beside it. Nations: rename, recolour, set
// the government, character, wealth, people and research of any nation, make
// new ones, or randomise them. Events: your own events with their own answers,
// on the day you choose. Settings: the name, the year it opens, who you play.
// Scenarios are kept in this browser and can be saved to a file and shared.
//
// Tools on the map: Select (click a nation; drag to move the map), Paint (drag
// over provinces to give them to the chosen nation; Shift+click takes a whole
// nation at once) and Capital. Right-drag always moves the map; the wheel zooms.

import { GOVERNMENTS, GOVERNMENT_INFO, type Government } from '../../shared/research';
import { PERSONALITIES, type Personality } from '../../shared/protocol';
import {
  SCENARIO_ERA_MAX, SCENARIO_PEOPLE, SCENARIO_WEALTH, emptyScenario, randomNation,
  type RawNation, type RawProvince, type RawWorld, type Scenario, type ScenarioEvent, type ScenarioNation,
} from '../../shared/scenario';
import type { Fx } from '../../shared/events-more';
import { ERA_NAMES } from '../../shared/research';
import type { Political } from './political';
import { hex } from './mini-globe';
import { PAINT_H, PAINT_W, brush, decodeHeights, encodeHeights, generatePlanet, metres, openOcean, paintFrom, randomContinents } from '../../shared/planet-gen';
import { deleteScenario, exportScenario, getScenario, importScenario, listScenarios, saveScenario } from './scenario-store';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
type Tab = 'planet' | 'nations' | 'events' | 'settings';
type Tool = 'select' | 'paint' | 'capital' | 'sculpt';
type Brush = 'land' | 'sea' | 'mountain' | 'smooth' | 'island';
/** The province map the editor draws and paints on. */
interface GridMap { width: number; height: number; grid: Uint16Array; idAt(lat: number, lon: number): number }
interface EdNation { id: number; name: string; short: string; color: string; base?: RawNation }

/** Effects an event answer can have, as the editor asks for them: [key, label, unit, scale to the game's number]. */
const FX_FIELDS: [string, string, string][] = [
  ['treasury', 'Treasury', '% of GDP'], ['gdp', 'GDP', '%'], ['stability', 'Stability', 'points'], ['capital', 'Political capital', 'points'],
  ['research', 'Research', 'points'], ['pop', 'Population', '%'], ['business', 'Business', 'support'], ['public', 'People', 'support'],
  ['military', 'Military', 'support'], ['growth', 'Growth for a year', '% a year'],
];

export interface EditorActions {
  /** Start a campaign with this scenario (the create-game screen, with it chosen). */
  play(sc: Scenario): void;
  close(): void;
}

export class ScenarioEditor {
  private el: HTMLElement;
  private canvas!: HTMLCanvasElement;
  private sc: Scenario = emptyScenario();
  private savedName?: string;
  private dirty = false;
  private tab: Tab = 'nations';
  private tool: Tool = 'select';
  private selected: number | null = null;
  private eventSel: string | null = null;
  private filter = '';
  // the map
  private provinces = new Map<number, RawProvince>();
  private baseOwner = new Map<number, number>();
  private owner: Int32Array;
  private nations = new Map<number, EdNation>();
  private lon0 = 10;
  private lat0 = 20;
  private scale = 3; // pixels per degree
  private undo: [number, number][][] = [];
  private centres = new Map<number, { lon: number; lat: number; area: number }>();
  private queued = 0;

  // the planet: the generated one (home), or one painted here and built into provinces
  private pol!: GridMap;
  private base!: RawWorld;
  private home: { pol: GridMap; base: RawWorld };
  private heights: Uint8Array | null = null; // the painting (720 x 360), while there is one
  private paintChanged = false; // painted since the world was last built from it
  private brushKind: Brush = 'land';
  private brushSize = 8;
  private landShare = 0.32;
  private nationCount = 60;
  private planetSeed = 1;
  private heightUndo: Uint8Array[] = [];
  private busyText = '';

  constructor(pol: Political, base: RawWorld, private actions: EditorActions, private elevAt: (lat: number, lon: number) => number) {
    this.home = { pol, base };
    this.owner = new Int32Array(1);
    this.setBase(pol, base);
    this.el = document.createElement('div');
    this.el.className = 'sc-editor';
    this.el.setAttribute('role', 'dialog');
    this.el.setAttribute('aria-label', 'Scenario editor');
    document.body.appendChild(this.el);
    void this.load(emptyScenario());
    this.el.addEventListener('click', (e) => this.onClick(e));
    this.el.addEventListener('input', (e) => this.onInput(e, false));
    this.el.addEventListener('change', (e) => this.onInput(e, true));
    window.addEventListener('resize', () => { if (this.el.isConnected) this.draw(); });
    window.addEventListener('keydown', (e) => {
      if (!this.el.isConnected || (e.target as HTMLElement).closest('input, textarea, select')) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); this.undoLast(); }
      else if (e.key === 'v') this.setTool('select');
      else if (e.key === 'b') this.setTool('paint');
      else if (e.key === 'c') this.setTool('capital');
    });
  }

  // ---- the scenario in hand ---------------------------------------------------------------

  /** The planet the scenario is made on: its province map and world file. */
  private setBase(pol: GridMap, base: RawWorld) {
    this.pol = pol; this.base = base;
    this.provinces.clear(); this.baseOwner.clear();
    for (const p of base.provinces) { this.provinces.set(p.id, p); if (p.kind === 'land' && p.nation !== undefined) this.baseOwner.set(p.id, p.nation); }
    this.owner = new Int32Array(Math.max(...base.provinces.map((p) => p.id)) + 1).fill(-1);
  }

  /** Build the world from a painting (shared with the game: the same painting and seed, the same planet). */
  private async build(heights: Uint8Array, seed: number, nations: number) {
    await this.busy('Building the planet: land, climate, provinces, cities and nations…');
    const gen = generatePlanet(heights, seed, nations);
    const { width, height, grid } = gen;
    this.setBase({
      width, height, grid,
      idAt: (lat, lon) => grid[Math.min(height - 1, Math.max(0, Math.floor(((90 - lat) / 180) * height))) * width + (Math.floor((((lon + 180) % 360 + 360) % 360) / 360 * width) % width)],
    }, gen.raw);
    this.busyText = '';
  }

  /** Say what is happening (and let the page draw it) before a long piece of work. */
  private async busy(text: string) {
    this.busyText = text;
    this.renderTop();
    const h = this.el.querySelector<HTMLElement>('.sc-hover');
    if (h) h.innerHTML = `<b>${esc(text)}</b>`;
    await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 30)));
  }

  /** Begin editing a scenario (a fresh one: the planet as generated). */
  private async load(sc: Scenario, savedName?: string) {
    if (sc.planet) {
      const p = sc.planet;
      this.heights = await decodeHeights(p.heights, p.w * p.h);
      this.planetSeed = p.seed; this.nationCount = p.nations;
      await this.build(this.heights, p.seed, p.nations);
    } else if (this.heights || this.base !== this.home.base) {
      this.heights = null;
      this.setBase(this.home.pol, this.home.base);
    }
    this.paintChanged = false;
    this.heightUndo = [];
    this.sc = JSON.parse(JSON.stringify(sc));
    this.savedName = savedName;
    this.dirty = false;
    this.undo = [];
    this.owner.fill(-1);
    for (const [id, n] of this.baseOwner) this.owner[id] = n;
    this.nations.clear();
    for (const n of this.base.nations) this.nations.set(n.id, { id: n.id, name: n.name, short: n.short, color: n.color, base: n });
    for (const e of this.sc.nations) {
      const n = this.nations.get(e.id) ?? { id: e.id, name: e.name ?? `Nation ${e.id}`, short: e.short ?? '', color: e.color ?? '#888888' };
      if (e.name) n.name = e.name;
      if (e.short) n.short = e.short;
      if (e.color) n.color = e.color;
      this.nations.set(e.id, n);
    }
    for (const [k, v] of Object.entries(this.sc.owners)) if (this.provinces.get(Number(k))?.kind === 'land') this.owner[Number(k)] = v;
    this.followCities();
    this.selected = null;
    this.eventSel = this.sc.events[0]?.id ?? null;
    this.recentre();
  }

  /** Cities go with the province around them. */
  private followCities() {
    for (const p of this.provinces.values()) if (p.parent !== undefined && this.provinces.get(p.parent)?.kind === 'land') this.owner[p.id] = this.owner[p.parent];
  }

  /** The scenario as it stands, with the borders as painted. */
  private current(): Scenario {
    const owners: Record<string, number> = {};
    for (const p of this.provinces.values()) {
      if (p.kind !== 'land' || p.parent !== undefined) continue;
      const o = this.owner[p.id];
      if (o >= 0 && o !== this.baseOwner.get(p.id)) owners[p.id] = o;
    }
    // nations that no longer hold land are dropped from the edits too
    const alive = new Set<number>();
    for (const p of this.provinces.values()) if (p.kind === 'land' && this.owner[p.id] >= 0) alive.add(this.owner[p.id]);
    return { ...this.sc, owners, nations: this.sc.nations.filter((n) => alive.has(n.id)), play: this.sc.play !== undefined && alive.has(this.sc.play) ? this.sc.play : undefined };
  }

  /** The edits for a nation (made on first change). */
  private edit(id: number): ScenarioNation {
    let e = this.sc.nations.find((n) => n.id === id);
    if (!e) { e = { id }; this.sc.nations.push(e); }
    return e;
  }

  private touched() { this.dirty = true; this.renderTop(); }

  // ---- open and close -----------------------------------------------------------------------

  open() {
    this.el.hidden = false;
    document.body.classList.add('editor-open');
    this.render();
  }

  close() {
    if (this.dirty && !window.confirm('Leave the editor? Changes since you last saved will be lost.')) return;
    this.el.remove();
    document.body.classList.remove('editor-open');
    this.actions.close();
  }

  // ---- drawing the page ---------------------------------------------------------------------

  private render() {
    this.el.innerHTML = `<header class="sc-top"></header>
      <div class="sc-body">
        <aside class="sc-side"><div class="sc-tabs" role="tablist">${(['planet', 'nations', 'events', 'settings'] as Tab[]).map((t) => `<button type="button" role="tab" data-sc="tab" data-tab="${t}" aria-selected="${this.tab === t}">${cap(t)}</button>`).join('')}</div><div class="sc-pane"></div></aside>
        <div class="sc-map">
          <canvas></canvas>
          <div class="sc-tools" role="toolbar" aria-label="Map tools"></div>
          <div class="sc-hover"></div>
        </div>
      </div>`;
    this.canvas = this.el.querySelector('canvas')!;
    this.bindMap();
    this.renderTop();
    this.renderTools();
    this.renderPane();
    this.draw();
  }

  private renderTop() {
    const top = this.el.querySelector('.sc-top');
    if (!top) return;
    if (this.busyText) { const st = top.querySelector('.sc-status'); if (st) st.textContent = this.busyText; return; }
    const saved = listScenarios();
    top.innerHTML = `<span class="label">SCENARIO EDITOR</span>
      <input class="text-input sc-name" data-f="name" maxlength="60" value="${esc(this.sc.name)}" aria-label="Scenario name">
      <span class="sc-status">${this.dirty ? 'unsaved changes' : this.savedName ? 'saved' : 'not saved yet'}</span>
      <span class="sc-top-actions">
        <button type="button" class="claim" data-sc="new">New</button>
        <select class="text-input" data-f="open" aria-label="Open a saved scenario"><option value="">Open…</option>${saved.map((s) => `<option value="${esc(s.name)}">${esc(s.name)}</option>`).join('')}</select>
        <button type="button" class="claim" data-sc="import">Import file</button>
        <button type="button" class="claim" data-sc="export">Save to file</button>
        <button type="button" class="claim primary" data-sc="save">Save</button>
        <button type="button" class="claim primary" data-sc="play">Play it…</button>
        <button type="button" class="link" data-sc="close">Close</button>
      </span>`;
  }

  private renderTools() {
    const t = this.el.querySelector('.sc-tools');
    if (!t) return;
    const b = (k: Tool, label: string, key: string, hint: string) => `<button type="button" data-sc="tool" data-tool="${k}" aria-pressed="${this.tool === k}" title="${esc(hint)}">${label} <kbd>${key}</kbd></button>`;
    const sel = this.selected !== null ? this.nations.get(this.selected) : undefined;
    if (this.tool === 'sculpt') {
      t.innerHTML = `<span class="sc-brush">Painting the planet: <b>${cap(this.brushKind)}</b>, size ${this.brushSize} · right-drag moves the map</span>
        <button type="button" data-sc="undo-paint" ${this.heightUndo.length ? '' : 'disabled'}>Undo</button>
        <button type="button" data-sc="zoom" data-z="1.4" aria-label="Zoom in">+</button><button type="button" data-sc="zoom" data-z="0.7" aria-label="Zoom out">−</button>`;
      return;
    }
    t.innerHTML = `${b('select', 'Select', 'V', 'Click a nation to edit it; drag to move the map')}
      ${b('paint', 'Paint borders', 'B', 'Drag over provinces to give them to the chosen nation; Shift+click takes a whole nation')}
      ${b('capital', 'Set capital', 'C', 'Click one of the chosen nation\'s provinces')}
      <button type="button" data-sc="undo" ${this.undo.length ? '' : 'disabled'} title="Undo the last stroke (Ctrl+Z)">Undo</button>
      <span class="sc-brush">${sel ? `<i style="background:${esc(sel.color)}"></i>${esc(sel.name)}` : 'No nation chosen'}</span>
      <button type="button" data-sc="zoom" data-z="1.4" aria-label="Zoom in">+</button><button type="button" data-sc="zoom" data-z="0.7" aria-label="Zoom out">−</button>`;
  }

  private renderPane() {
    this.el.querySelectorAll<HTMLElement>('[data-sc="tab"]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === this.tab)));
    const pane = this.el.querySelector<HTMLElement>('.sc-pane');
    if (!pane) return;
    const scroll = pane.scrollTop;
    pane.innerHTML = this.tab === 'planet' ? this.planetHtml() : this.tab === 'nations' ? this.nationsHtml() : this.tab === 'events' ? this.eventsHtml() : this.settingsHtml();
    pane.scrollTop = scroll;
  }

  private landOf(id: number) {
    let n = 0, pop = 0;
    for (const p of this.provinces.values()) if (p.kind === 'land' && p.parent === undefined && this.owner[p.id] === id) { n++; pop += p.pop ?? 0; }
    return { n, pop };
  }

  private planetHtml() {
    const painted = !!this.heights;
    const b = (k: Brush, label: string, hint: string) => `<button type="button" class="chip${this.brushKind === k ? ' on' : ''}" data-sc="brush" data-brush="${k}" aria-pressed="${this.brushKind === k}" title="${esc(hint)}">${label}</button>`;
    return `<section class="sc-form">
      <div class="sc-form-head"><b>${painted ? 'A planet of your own' : 'The planet as generated'}</b></div>
      <p class="hint">${painted ? 'Paint on the map: drag to raise land or sink it into the sea; right-drag moves the map. Then <b>Build the world</b>: provinces, cities, climate and nations are made from your painting.' : 'Every scenario starts on the generated planet. To make continents and islands of your own, start a painting:'}</p>
      <div class="sc-row"><button type="button" class="claim" data-sc="start-paint" data-from="planet" title="This planet's land and seas, ready to change">From this planet</button>
        <button type="button" class="claim" data-sc="start-paint" data-from="ocean" title="Open sea everywhere: paint every coast yourself">Open ocean</button>
        <button type="button" class="claim" data-sc="start-paint" data-from="random" title="Continents at random">Random continents</button></div>
      <label>Land for random continents <output>${Math.round(this.landShare * 100)}%</output><input type="range" data-f="p-land" min="0.1" max="0.6" step="0.02" value="${this.landShare}"></label>
    </section>
    ${painted ? `<section class="sc-form">
      <div class="sc-form-head"><b>Brushes</b><span class="muted">paint by dragging on the map</span></div>
      <div class="chips">${b('land', 'Land', 'Raise land out of the sea, and gently higher')}${b('sea', 'Sea', 'Sink land into the sea, and the sea deeper')}${b('mountain', 'Mountains', 'Raise mountains')}${b('smooth', 'Smooth', 'Soften heights and coasts')}${b('island', 'Island', 'Click to drop an island of the brush\'s size')}</div>
      <label>Brush size <output>${this.brushSize}</output><input type="range" data-f="p-size" min="1" max="40" step="1" value="${this.brushSize}"></label>
      <div class="sc-row"><button type="button" class="claim" data-sc="undo-paint" ${this.heightUndo.length ? '' : 'disabled'}>Undo stroke</button></div>
    </section>
    <section class="sc-form">
      <label>Nations to found <output>${this.nationCount}</output><input type="range" data-f="p-nations" min="2" max="160" step="1" value="${this.nationCount}"></label>
      <p class="hint">${this.paintChanged || this.base === this.home.base ? 'Build the world to make provinces, cities, climate and nations from the painting. Nations and borders you have edited start again.' : 'Built. Edit its nations in the Nations tab, or paint more and build again.'}</p>
      <div class="sc-row"><button type="button" class="claim primary" data-sc="build">Build the world</button><button type="button" class="link" data-sc="drop-paint">Back to the generated planet</button></div>
    </section>` : ''}`;
  }

  private nationsHtml() {
    const counts = new Map<number, number>();
    for (const p of this.provinces.values()) if (p.kind === 'land' && p.parent === undefined && this.owner[p.id] >= 0) counts.set(this.owner[p.id], (counts.get(this.owner[p.id]) ?? 0) + 1);
    const q = this.filter.toLowerCase();
    const list = [...this.nations.values()].filter((n) => (counts.get(n.id) ?? 0) > 0 || n.id === this.selected).filter((n) => !q || n.name.toLowerCase().includes(q))
      .sort((a, b) => a.name.localeCompare(b.name));
    const sel = this.selected !== null ? this.nations.get(this.selected) : undefined;
    return `<div class="sc-row"><button type="button" class="claim primary" data-sc="new-nation">+ New nation</button><button type="button" class="claim" data-sc="random-all">Randomise every nation</button></div>
      ${sel ? this.nationForm(sel) : '<p class="hint">Click a nation on the map, or in the list, to edit it. Paint borders with <b>Paint borders</b> (B): choose a nation, then drag over the map.</p>'}
      <input class="text-input" data-f="filter" placeholder="Find a nation" value="${esc(this.filter)}" aria-label="Find a nation">
      <ul class="sc-list">${list.map((n) => `<li><button type="button" data-sc="pick" data-id="${n.id}" aria-pressed="${n.id === this.selected}"><i style="background:${esc(n.color)}"></i>${esc(n.name)}<span>${counts.get(n.id) ?? 0}</span></button></li>`).join('')}</ul>`;
  }

  private nationForm(n: EdNation) {
    const e = this.sc.nations.find((x) => x.id === n.id) ?? { id: n.id };
    const land = this.landOf(n.id);
    const capital = e.capital ?? n.base?.capital;
    const capName = capital !== undefined && this.owner[capital] === n.id ? this.provinces.get(capital)?.name : undefined;
    const opt = (v: string, label: string, cur?: string) => `<option value="${v}" ${cur === v ? 'selected' : ''}>${esc(label)}</option>`;
    const people = e.people ?? 1, wealth = e.wealth ?? 1;
    return `<section class="sc-form">
      <div class="sc-form-head"><i style="background:${esc(n.color)}"></i><b>${esc(n.name)}</b><span class="muted">${land.n} provinces · ${(land.pop * people / 1e6).toFixed(1)}m people</span></div>
      <label>Name<input class="text-input" data-f="n-name" maxlength="48" value="${esc(n.name)}"></label>
      <label>Short name<input class="text-input" data-f="n-short" maxlength="16" value="${esc(n.short)}"></label>
      <label>Colour<input type="color" data-f="n-color" value="${esc(n.color)}"></label>
      <label>Government<select class="text-input" data-f="n-gov">${opt('', 'As the game picks it', e.government)}${GOVERNMENTS.map((g) => opt(g, GOVERNMENT_INFO[g].name, e.government)).join('')}</select></label>
      <label>Character (how the AI plays it)<select class="text-input" data-f="n-char">${opt('', 'As the game picks it', e.personality)}${PERSONALITIES.map((p) => opt(p, cap(p), e.personality)).join('')}</select></label>
      <label>Wealth <output>${wealth.toFixed(2)}×</output><input type="range" data-f="n-wealth" min="${SCENARIO_WEALTH[0]}" max="${SCENARIO_WEALTH[1]}" step="0.25" value="${wealth}"></label>
      <label>People <output>${people.toFixed(2)}×</output><input type="range" data-f="n-people" min="${SCENARIO_PEOPLE[0]}" max="${SCENARIO_PEOPLE[1]}" step="0.25" value="${people}"></label>
      <label>Research at the start<select class="text-input" data-f="n-era">${Array.from({ length: SCENARIO_ERA_MAX + 1 }, (_, i) => opt(String(i), i ? `Everything to era ${i} (${ERA_NAMES[i]})` : 'Nothing yet', String(e.era ?? 0))).join('')}</select></label>
      <div class="sc-row"><span>Capital: <b>${esc(capName ?? 'its largest city')}</b></span><button type="button" class="link" data-sc="tool" data-tool="capital">Pick on the map</button></div>
      <label class="check plain"><input type="checkbox" data-f="n-play" ${this.sc.play === n.id ? 'checked' : ''}>I play this nation</label>
      <div class="sc-row"><button type="button" class="claim" data-sc="random-one">Randomise it</button><button type="button" class="claim" data-sc="tool" data-tool="paint">Paint its borders</button><button type="button" class="link" data-sc="deselect">Done</button></div>
    </section>`;
  }

  private eventsHtml() {
    const ev = this.sc.events.find((x) => x.id === this.eventSel);
    const nations = [...this.nations.values()].sort((a, b) => a.name.localeCompare(b.name));
    return `<div class="sc-row"><button type="button" class="claim primary" data-sc="new-event">+ New event</button></div>
      <ul class="sc-list">${this.sc.events.slice().sort((a, b) => a.day - b.day).map((x) => `<li><button type="button" data-sc="pick-event" data-id="${esc(x.id)}" aria-pressed="${x.id === this.eventSel}">${esc(x.title || 'Untitled')}<span>day ${x.day}</span></button></li>`).join('') || '<li class="hint">No events yet. Events of your own happen on the day you set, to the nations you choose, with the answers you write.</li>'}</ul>
      ${ev ? `<section class="sc-form">
        <label>Title<input class="text-input" data-f="e-title" maxlength="80" value="${esc(ev.title)}"></label>
        <label>What happens<textarea class="text-input" data-f="e-text" rows="3" maxlength="600">${esc(ev.text)}</textarea></label>
        <label>Day (after the start)<input class="text-input" type="number" min="0" max="36500" data-f="e-day" value="${ev.day}"></label>
        <label>Happens to<select class="text-input" data-f="e-to"><option value="all" ${ev.to === 'all' ? 'selected' : ''}>Every nation</option><option value="players" ${ev.to === 'players' ? 'selected' : ''}>The player's nation only</option>${nations.map((n) => `<option value="${n.id}" ${ev.to === n.id ? 'selected' : ''}>${esc(n.name)}</option>`).join('')}</select></label>
        ${ev.options.map((o, i) => this.optionForm(o.text, o.fx, i)).join('')}
        <div class="sc-row">${ev.options.length < 3 ? '<button type="button" class="claim" data-sc="add-option">+ Another answer</button>' : ''}<button type="button" class="claim danger" data-sc="del-event">Delete this event</button></div>
      </section>` : ''}`;
  }

  private optionForm(text: string, fx: Fx, i: number) {
    const v = (k: string) => {
      const x = k === 'treasury' || k === 'gdp' || k === 'pop' ? ((fx as Record<string, number>)[k] ?? 0) * 100
        : k === 'business' || k === 'public' || k === 'military' ? fx.pillars?.[k] ?? 0
        : k === 'growth' ? (fx.mod?.growth ?? 0) * 100 : ((fx as Record<string, number>)[k] ?? 0);
      return x ? String(Math.round(x * 100) / 100) : '';
    };
    return `<fieldset class="sc-option"><legend>Answer ${i + 1}${i ? ` <button type="button" class="link" data-sc="del-option" data-i="${i}">remove</button>` : ''}</legend>
      <input class="text-input" data-f="o-text" data-i="${i}" maxlength="80" placeholder="What the leader says" value="${esc(text)}">
      <div class="sc-fx">${FX_FIELDS.map(([k, label, unit]) => `<label>${label}<input class="text-input" type="number" step="any" data-f="o-fx" data-i="${i}" data-k="${k}" value="${v(k)}" placeholder="0"><em>${unit}</em></label>`).join('')}</div>
    </fieldset>`;
  }

  private settingsHtml() {
    const nations = [...this.nations.values()].filter((n) => this.landOf(n.id).n).sort((a, b) => a.name.localeCompare(b.name));
    return `<section class="sc-form">
      <label>Name<input class="text-input" data-f="name" maxlength="60" value="${esc(this.sc.name)}"></label>
      <label>About it (shown when choosing it)<textarea class="text-input" data-f="desc" rows="4" maxlength="2000">${esc(this.sc.description ?? '')}</textarea></label>
      <label>The year it opens (1 January)<input class="text-input" type="number" min="1900" max="2300" data-f="year" value="${this.sc.year ?? 2026}"></label>
      <label>The player leads<select class="text-input" data-f="play"><option value="">Chosen on the map once the world opens</option>${nations.map((n) => `<option value="${n.id}" ${this.sc.play === n.id ? 'selected' : ''}>${esc(n.name)}</option>`).join('')}</select></label>
      <p class="hint">${this.heights ? 'The land and seas are your own painting (the Planet tab).' : 'The land and seas are the planet\'s own; paint continents and islands of your own in the Planet tab.'}</p>
      <div class="sc-row"><button type="button" class="claim" data-sc="reset-map">Undo all border changes</button>${this.savedName ? '<button type="button" class="claim danger" data-sc="delete">Delete this scenario</button>' : ''}</div>
    </section>`;
  }

  // ---- what the player does -----------------------------------------------------------------

  private onClick(e: Event) {
    const t = (e.target as HTMLElement).closest<HTMLElement>('[data-sc]');
    if (!t) return;
    const a = t.dataset.sc;
    if (a === 'close') this.close();
    else if (a === 'tab') { this.tab = t.dataset.tab as Tab; if (this.tab === 'planet' && this.heights) this.setTool('sculpt'); else if (this.tool === 'sculpt') this.setTool('select'); this.renderPane(); this.draw(); }
    else if (a === 'brush') { this.brushKind = t.dataset.brush as Brush; this.setTool('sculpt'); this.renderPane(); }
    else if (a === 'start-paint') {
      if ((Object.keys(this.sc.owners).length || this.sc.nations.length || this.heights) && !window.confirm('Start a new painting? Your borders and nation changes start again.')) return;
      const from = t.dataset.from;
      this.planetSeed = Math.floor(Math.random() * 1e6);
      this.heights = from === 'ocean' ? openOcean() : from === 'random' ? randomContinents(this.planetSeed, this.landShare) : paintFrom(this.elevAt);
      this.paintChanged = true; this.heightUndo = [];
      this.setTool('sculpt'); this.renderPane(); this.draw(); this.touched();
    }
    else if (a === 'undo-paint') { const h = this.heightUndo.pop(); if (h) { this.heights = h; this.paintChanged = true; this.renderPane(); this.draw(); } }
    else if (a === 'build') void this.buildWorld();
    else if (a === 'drop-paint') {
      if (!window.confirm('Go back to the generated planet? Your painting, borders and nation changes are dropped.')) return;
      this.heights = null; delete this.sc.planet;
      this.setBase(this.home.pol, this.home.base);
      this.resetNations(); this.setTool('select'); this.renderPane(); this.draw(); this.touched();
    }
    else if (a === 'tool') this.setTool(t.dataset.tool as Tool);
    else if (a === 'undo') this.undoLast();
    else if (a === 'zoom') { this.scale = Math.max(this.minScale(), Math.min(80, this.scale * Number(t.dataset.z))); this.draw(); }
    else if (a === 'pick') this.select(Number(t.dataset.id), true);
    else if (a === 'deselect') { this.selected = null; this.renderPane(); this.renderTools(); this.draw(); }
    else if (a === 'new-nation') this.newNation();
    else if (a === 'random-one' && this.selected !== null) { this.randomise(this.selected); this.renderPane(); this.renderTools(); this.draw(); this.touched(); }
    else if (a === 'random-all') {
      if (!window.confirm('Give every nation a new random name, colour, government and character?')) return;
      for (const n of this.nations.values()) if (this.landOf(n.id).n) this.randomise(n.id);
      this.renderPane(); this.renderTools(); this.draw(); this.touched();
    }
    else if (a === 'new-event') {
      const id = `e${Date.now().toString(36)}`;
      this.sc.events.push({ id, title: 'A new event', text: '', day: 30, to: 'players', options: [{ text: 'So be it', fx: {} }] });
      this.eventSel = id; this.renderPane(); this.touched();
    }
    else if (a === 'pick-event') { this.eventSel = t.dataset.id!; this.renderPane(); }
    else if (a === 'del-event') { this.sc.events = this.sc.events.filter((x) => x.id !== this.eventSel); this.eventSel = this.sc.events[0]?.id ?? null; this.renderPane(); this.touched(); }
    else if (a === 'add-option') { this.currentEvent()?.options.push({ text: '', fx: {} }); this.renderPane(); this.touched(); }
    else if (a === 'del-option') { this.currentEvent()?.options.splice(Number(t.dataset.i), 1); this.renderPane(); this.touched(); }
    else if (a === 'reset-map') {
      if (!window.confirm('Put every border back as the planet has it?')) return;
      for (const [id, n] of this.baseOwner) this.owner[id] = n;
      this.undo = []; this.recentre(); this.renderPane(); this.renderTools(); this.draw(); this.touched();
    }
    else if (a === 'new') {
      if (this.dirty && !window.confirm('Start a new scenario? Changes since you last saved will be lost.')) return;
      void this.load(emptyScenario()).then(() => this.render());
    }
    else if (a === 'save') void this.save();
    else if (a === 'export') void (this.heights && this.paintChanged ? this.buildWorld() : Promise.resolve()).then(() => exportScenario(this.current()));
    else if (a === 'import') void importScenario().then((r) => { if (typeof r === 'string') { window.alert(r); return; } void this.load(r).then(() => { this.dirty = true; this.render(); }); });
    else if (a === 'delete' && this.savedName) {
      if (!window.confirm(`Delete "${this.savedName}"?`)) return;
      deleteScenario(this.savedName); void this.load(emptyScenario()).then(() => this.render());
    }
    else if (a === 'play') {
      void this.save().then((ok) => {
        if (!ok) return;
        this.el.remove(); document.body.classList.remove('editor-open');
        this.actions.play(this.current());
      });
    }
  }

  private onInput(e: Event, committed: boolean) {
    const t = e.target as HTMLInputElement;
    const f = t.dataset.f;
    if (!f) return;
    const n = this.selected !== null ? this.nations.get(this.selected) : undefined;
    const ev = this.currentEvent();
    if (f === 'open') {
      if (!t.value) return;
      if (this.dirty && !window.confirm('Open another scenario? Changes since you last saved will be lost.')) { t.value = ''; return; }
      const sc = getScenario(t.value);
      if (sc) void this.load(sc, sc.name).then(() => this.render());
      return;
    }
    if (f === 'p-land' || f === 'p-size' || f === 'p-nations') {
      const v = Number(t.value);
      if (f === 'p-land') this.landShare = v; else if (f === 'p-size') this.brushSize = v; else { this.nationCount = v; this.paintChanged = true; }
      const out = t.parentElement?.querySelector('output');
      if (out) out.textContent = f === 'p-land' ? `${Math.round(v * 100)}%` : String(v);
      return;
    }
    if (f === 'filter') { this.filter = t.value; if (committed) return; this.renderPane(); const i = this.el.querySelector<HTMLInputElement>('[data-f="filter"]'); i?.focus(); i?.setSelectionRange(i.value.length, i.value.length); return; }
    if (f === 'name') { this.sc.name = t.value.trim() || 'My scenario'; this.dirty = true; if (committed) this.renderTop(); return; }
    if (f === 'desc') { this.sc.description = t.value; this.dirty = true; return; }
    if (f === 'year') { const y = Math.round(Number(t.value)); if (y >= 1900 && y <= 2300) this.sc.year = y; this.dirty = true; return; }
    if (f === 'play') { this.sc.play = t.value ? Number(t.value) : undefined; this.touched(); return; }
    if (n) {
      const ed = this.edit(n.id);
      if (f === 'n-name') { n.name = ed.name = t.value.slice(0, 48) || n.name; this.dirty = true; if (committed) { this.renderPane(); this.renderTools(); this.draw(); } return; }
      if (f === 'n-short') { n.short = ed.short = t.value.slice(0, 16); this.dirty = true; return; }
      if (f === 'n-color') { n.color = ed.color = t.value; this.dirty = true; this.draw(); if (committed) { this.renderPane(); this.renderTools(); } return; }
      if (f === 'n-gov') { ed.government = (t.value || undefined) as Government | undefined; this.touched(); return; }
      if (f === 'n-char') { ed.personality = (t.value || undefined) as Personality | undefined; this.touched(); return; }
      if (f === 'n-wealth' || f === 'n-people') {
        const v = Number(t.value);
        if (f === 'n-wealth') ed.wealth = v; else ed.people = v;
        const out = t.parentElement?.querySelector('output');
        if (out) out.textContent = `${v.toFixed(2)}×`;
        this.dirty = true;
        if (committed) this.renderPane();
        return;
      }
      if (f === 'n-era') { ed.era = Number(t.value) || undefined; this.touched(); return; }
      if (f === 'n-play') { this.sc.play = t.checked ? n.id : undefined; this.touched(); return; }
    }
    if (ev) {
      if (f === 'e-title') { ev.title = t.value; this.dirty = true; if (committed) this.renderPane(); return; }
      if (f === 'e-text') { ev.text = t.value; this.dirty = true; return; }
      if (f === 'e-day') { ev.day = Math.max(0, Math.round(Number(t.value) || 0)); this.dirty = true; if (committed) this.renderPane(); return; }
      if (f === 'e-to') { ev.to = t.value === 'all' || t.value === 'players' ? t.value : Number(t.value); this.touched(); return; }
      const o = ev.options[Number(t.dataset.i)];
      if (!o) return;
      if (f === 'o-text') { o.text = t.value; this.dirty = true; return; }
      if (f === 'o-fx') { setFx(o.fx, t.dataset.k!, Number(t.value) || 0); this.dirty = true; return; }
    }
  }

  private currentEvent(): ScenarioEvent | undefined { return this.sc.events.find((x) => x.id === this.eventSel); }

  /** Build the world from the painting: the scenario's nations, borders and nation-bound events start again. */
  private async buildWorld() {
    if (!this.heights) return;
    await this.build(this.heights, this.planetSeed, this.nationCount);
    this.sc.planet = { v: 1, w: PAINT_W, h: PAINT_H, seed: this.planetSeed, nations: this.nationCount, heights: await encodeHeights(this.heights) };
    this.paintChanged = false;
    this.resetNations();
    this.tab = 'nations';
    this.setTool('select');
    this.renderPane(); this.renderTools(); this.draw(); this.touched();
    this.hover(`Built: ${this.base.nations.length} nations on ${this.base.provinces.filter((p) => p.kind === 'land' && !p.city).length} provinces. Click a nation to edit it.`);
  }

  /** Nations and borders as the base planet has them (after the planet changed). */
  private resetNations() {
    this.sc.owners = {}; this.sc.nations = []; this.sc.play = undefined;
    for (const ev of this.sc.events) if (typeof ev.to === 'number') ev.to = 'players';
    this.owner.fill(-1);
    for (const [id, n] of this.baseOwner) this.owner[id] = n;
    this.followCities();
    this.nations.clear();
    for (const n of this.base.nations) this.nations.set(n.id, { id: n.id, name: n.name, short: n.short, color: n.color, base: n });
    this.selected = null; this.undo = [];
    this.recentre();
  }

  private async save() {
    if (this.heights && this.paintChanged) await this.buildWorld(); // the painting goes into the world before it is kept
    const sc = this.current();
    if (!sc.name.trim()) { window.alert('Give the scenario a name first.'); return false; }
    if (sc.name !== this.savedName && getScenario(sc.name) && !window.confirm(`There is already a scenario called "${sc.name}". Replace it?`)) return false;
    if (!saveScenario(sc, this.savedName)) { window.alert('There is no room left to keep it here. Save it to a file instead.'); return false; }
    this.savedName = sc.name;
    this.dirty = false;
    this.renderTop();
    return true;
  }

  private setTool(t: Tool) {
    if (t === 'sculpt' && !this.heights) t = 'select';
    if (t !== 'sculpt' && this.tool === 'sculpt' && this.tab === 'planet') this.tab = 'nations';
    if ((t === 'paint' || t === 'capital') && this.selected === null) { this.hover('Choose a nation first: click it on the map, or in the list, or make a new one.'); this.tool = 'select'; }
    else this.tool = t;
    this.renderTools();
    this.canvas.style.cursor = this.tool === 'select' ? 'grab' : 'crosshair';
  }

  private select(id: number, centre = false) {
    this.selected = id;
    this.tab = 'nations';
    if (centre) {
      const c = this.centres.get(id);
      if (c) {
        // centred, and zoomed so its land fills about a third of the map
        this.lon0 = c.lon; this.lat0 = c.lat;
        const across = Math.max(2, Math.sqrt(c.area) / 111);
        this.scale = Math.max(this.minScale(), Math.min(40, (this.canvas.clientWidth || 900) / (across * 3)));
      }
    }
    this.renderPane(); this.renderTools(); this.draw();
  }

  private newNation() {
    const id = Math.max(...this.nations.keys(), 0) + 1;
    const r = randomNation(id, 'New Land');
    this.nations.set(id, { id, name: `New nation ${id}`, short: `New ${id}`, color: r.color });
    this.sc.nations.push({ id, name: `New nation ${id}`, short: `New ${id}`, color: r.color });
    this.selected = id;
    this.setTool('paint');
    this.renderPane();
    this.hover('A new nation: paint its land on the map, then name it (or press Randomise it).');
    this.touched();
  }

  /** A random name (after its capital), colour, government and character. */
  private randomise(id: number) {
    const n = this.nations.get(id)!;
    const e = this.edit(id);
    const capital = (e.capital !== undefined && this.owner[e.capital] === id ? e.capital : undefined) ?? (n.base && this.owner[n.base.capital] === id ? n.base.capital : undefined)
      ?? [...this.provinces.values()].filter((p) => p.kind === 'land' && this.owner[p.id] === id).sort((a, b) => (b.pop ?? 0) - (a.pop ?? 0))[0]?.id;
    const r = randomNation(id, this.provinces.get(capital ?? -1)?.name ?? 'Land');
    Object.assign(n, { name: r.name, short: r.short, color: r.color });
    Object.assign(e, { name: r.name, short: r.short, color: r.color, government: r.government, personality: r.personality });
  }

  private undoLast() {
    const stroke = this.undo.pop();
    if (!stroke) return;
    for (const [id, was] of stroke.reverse()) this.owner[id] = was;
    this.followCities(); this.recentre(); this.renderPane(); this.renderTools(); this.draw(); this.touched();
  }

  private hover(text: string) {
    const h = this.el.querySelector<HTMLElement>('.sc-hover');
    if (h) h.innerHTML = text;
  }

  // ---- the map ------------------------------------------------------------------------------

  private minScale() { return Math.max(1, (this.canvas?.clientWidth ?? 1000) / 360); }

  private provinceAt(clientX: number, clientY: number) {
    const r = this.canvas.getBoundingClientRect();
    const lon = this.lon0 + (clientX - r.left - r.width / 2) / this.scale, lat = this.lat0 - (clientY - r.top - r.height / 2) / this.scale;
    if (lat > 90 || lat < -90) return undefined;
    return this.provinces.get(this.pol.idAt(lat, ((lon + 540) % 360) - 180));
  }

  private bindMap() {
    const c = this.canvas;
    let drag: { x: number; y: number; lon: number; lat: number; pan: boolean } | null = null;
    let stroke: [number, number][] | null = null;
    const paint = (e: PointerEvent) => {
      const p = this.provinceAt(e.clientX, e.clientY);
      if (!p || p.kind !== 'land' || this.selected === null) return;
      const id = p.parent ?? p.id;
      if (this.owner[id] === this.selected) return;
      stroke!.push([id, this.owner[id]]);
      this.owner[id] = this.selected;
      for (const q of this.provinces.values()) if (q.parent === id) { stroke!.push([q.id, this.owner[q.id]]); this.owner[q.id] = this.selected; }
      this.draw();
    };
    c.addEventListener('contextmenu', (e) => e.preventDefault());
    let sculpting = false;
    const cellAt = (e: PointerEvent): [number, number] | null => {
      const r = c.getBoundingClientRect();
      const lon = this.lon0 + (e.clientX - r.left - r.width / 2) / this.scale, lat = this.lat0 - (e.clientY - r.top - r.height / 2) / this.scale;
      if (lat > 90 || lat < -90) return null;
      return [Math.floor(((((lon + 180) % 360) + 360) % 360) / 360 * PAINT_W) % PAINT_W, Math.min(PAINT_H - 1, Math.floor(((90 - lat) / 180) * PAINT_H))];
    };
    const sculpt = (e: PointerEvent) => {
      const at = cellAt(e);
      if (!at || !this.heights) return;
      if (this.brushKind === 'island') {
        // a ragged island: a few overlapping blobs of land, a hill or two
        for (let k = 0; k < 7; k++) {
          const a = Math.random() * Math.PI * 2, d = Math.random() * this.brushSize * 0.6;
          brush(this.heights, Math.round(at[0] + Math.cos(a) * d * 1.3), Math.round(at[1] + Math.sin(a) * d), Math.max(1, this.brushSize * (0.35 + Math.random() * 0.4)), 'land', 1);
        }
        brush(this.heights, at[0], at[1], Math.max(1, this.brushSize * 0.3), 'mountain', 0.4);
      } else brush(this.heights, at[0], at[1], this.brushSize, this.brushKind, this.brushKind === 'mountain' ? 0.35 : 0.6);
      this.paintChanged = true;
      this.draw();
    };
    c.addEventListener('pointerdown', (e) => {
      c.setPointerCapture(e.pointerId);
      if (this.tool === 'sculpt' && e.button === 0 && this.heights) {
        this.heightUndo.push(Uint8Array.from(this.heights));
        if (this.heightUndo.length > 12) this.heightUndo.shift();
        sculpting = this.brushKind !== 'island';
        sculpt(e);
        return;
      }
      const pan = e.button !== 0 || this.tool === 'select';
      drag = { x: e.clientX, y: e.clientY, lon: this.lon0, lat: this.lat0, pan };
      if (pan || e.button !== 0) return;
      const p = this.provinceAt(e.clientX, e.clientY);
      if (this.tool === 'capital') {
        if (p && p.kind === 'land' && this.selected !== null && this.owner[p.id] === this.selected) {
          this.edit(this.selected).capital = p.id; this.setTool('select'); this.renderPane(); this.touched(); this.draw();
        } else this.hover('A capital must be one of the chosen nation\'s own provinces.');
        drag = null;
        return;
      }
      stroke = [];
      if (e.shiftKey && p && p.kind === 'land' && this.selected !== null) {
        // take a whole nation at once
        const from = this.owner[p.id];
        for (const q of this.provinces.values()) if (q.kind === 'land' && this.owner[q.id] === from) { stroke.push([q.id, from]); this.owner[q.id] = this.selected; }
        this.draw();
      } else paint(e);
    });
    c.addEventListener('pointermove', (e) => {
      if (sculpting) { sculpt(e); return; }
      if (this.tool === 'sculpt' && !drag && this.heights) {
        const at = cellAt(e);
        if (at) { const m = metres(this.heights[at[1] * PAINT_W + at[0]]); this.hover(m > 0 ? `Land, ${Math.round(m)} m high` : `Sea, ${Math.round(-m)} m deep`); }
        return;
      }
      if (drag?.pan) {
        this.lon0 = drag.lon - (e.clientX - drag.x) / this.scale;
        this.lat0 = Math.max(-80, Math.min(80, drag.lat + (e.clientY - drag.y) / this.scale));
        this.draw();
        return;
      }
      if (drag && stroke) { paint(e); return; }
      const p = this.provinceAt(e.clientX, e.clientY);
      if (!p) { this.hover(''); return; }
      const n = p.kind === 'land' ? this.nations.get(this.owner[p.id]) : undefined;
      this.hover(p.kind === 'sea' ? `${esc(p.name)} · sea` : `<b>${esc(p.name)}</b> · ${n ? esc(n.name) : 'no nation'}${p.pop ? ` · ${(p.pop / 1e6).toFixed(2)}m people` : ''}`);
    });
    c.addEventListener('pointerup', (e) => {
      if (sculpting) { sculpting = false; this.renderTools(); if (this.tab === 'planet') this.renderPane(); return; }
      const was = drag;
      drag = null;
      if (stroke) {
        if (stroke.length) { this.undo.push(stroke); this.recentre(); this.renderPane(); this.renderTools(); this.touched(); }
        stroke = null;
        return;
      }
      // a click (not a drag) in Select picks the nation under it
      if (was?.pan && e.button === 0 && Math.abs(e.clientX - was.x) + Math.abs(e.clientY - was.y) < 4) {
        const p = this.provinceAt(e.clientX, e.clientY);
        if (p?.kind === 'land' && this.owner[p.id] >= 0) this.select(this.owner[p.id]);
      }
    });
    c.addEventListener('wheel', (e) => {
      e.preventDefault();
      const r = c.getBoundingClientRect(), mx = e.clientX - r.left - r.width / 2, my = e.clientY - r.top - r.height / 2;
      const lon = this.lon0 + mx / this.scale, lat = this.lat0 - my / this.scale;
      this.scale = Math.max(this.minScale(), Math.min(80, this.scale * (e.deltaY < 0 ? 1.2 : 1 / 1.2)));
      this.lon0 = lon - mx / this.scale; this.lat0 = Math.max(-80, Math.min(80, lat + my / this.scale));
      this.draw();
    }, { passive: false });
  }

  /** Where each nation's name goes: the middle of its land, weighted by area. */
  private recentre() {
    const acc = new Map<number, { x: number; y: number; z: number; area: number }>();
    for (const p of this.provinces.values()) {
      if (p.kind !== 'land' || this.owner[p.id] < 0) continue;
      const a = acc.get(this.owner[p.id]) ?? { x: 0, y: 0, z: 0, area: 0 };
      const [lo, la] = p.label, w = p.area || 1, D = Math.PI / 180;
      a.x += Math.cos(la * D) * Math.cos(lo * D) * w; a.y += Math.cos(la * D) * Math.sin(lo * D) * w; a.z += Math.sin(la * D) * w; a.area += w;
      acc.set(this.owner[p.id], a);
    }
    this.centres.clear();
    for (const [id, a] of acc) this.centres.set(id, { lon: (Math.atan2(a.y, a.x) * 180) / Math.PI, lat: (Math.atan2(a.z, Math.hypot(a.x, a.y)) * 180) / Math.PI, area: a.area });
  }

  private draw() {
    if (this.queued || !this.canvas) return;
    this.queued = requestAnimationFrame(() => { this.queued = 0; this.paint(); });
  }

  private paint() {
    const c = this.canvas, W = Math.max(1, c.clientWidth), H = Math.max(1, c.clientHeight);
    if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
    this.scale = Math.max(this.minScale(), this.scale);
    const g = c.getContext('2d')!, img = g.createImageData(W, H), px = new Uint32Array(img.data.buffer);
    const GW = this.pol.width, GH = this.pol.height, grid = this.pol.grid;
    // colour of each province, by its owner (little-endian ABGR)
    const pack = (r: number, gg: number, b: number) => (255 << 24) | (Math.min(255, b) << 16) | (Math.min(255, gg) << 8) | Math.min(255, r);
    const SEA = pack(12, 28, 48), LAND = pack(70, 80, 92);
    const colOf = new Map<number, number>(), border = new Map<number, number>(), bright = new Map<number, number>();
    for (const n of this.nations.values()) {
      const [r, gg, b] = hex(n.color);
      colOf.set(n.id, pack(r, gg, b)); border.set(n.id, pack(r * 0.45, gg * 0.45, b * 0.45)); bright.set(n.id, pack(r * 1.25 + 30, gg * 1.25 + 30, b * 1.25 + 30));
    }
    // which grid row and column each screen row and column shows
    const gx = new Int32Array(W), gy = new Int32Array(H);
    for (let x = 0; x < W; x++) { const lon = this.lon0 + (x + 0.5 - W / 2) / this.scale; gx[x] = Math.floor(((((lon + 180) % 360) + 360) % 360) / 360 * GW) % GW; }
    for (let y = 0; y < H; y++) { const lat = this.lat0 - (y + 0.5 - H / 2) / this.scale; gy[y] = lat > 90 || lat < -90 ? -1 : Math.min(GH - 1, Math.floor(((90 - lat) / 180) * GH)); }
    const ids = new Int32Array(W * H);
    const kindSea = new Uint8Array(this.owner.length);
    for (const p of this.provinces.values()) if (p.kind === 'sea') kindSea[p.id] = 1;
    for (let y = 0; y < H; y++) {
      const row = gy[y];
      for (let x = 0; x < W; x++) {
        const i = y * W + x;
        if (row < 0) { ids[i] = -1; px[i] = pack(5, 9, 18); continue; }
        const id = grid[row * GW + gx[x]];
        ids[i] = id;
        if (!id || kindSea[id]) { px[i] = SEA; continue; }
        const o = this.owner[id];
        px[i] = o >= 0 ? colOf.get(o) ?? LAND : LAND;
      }
    }
    // borders: dark between nations, faint between provinces (close in); the chosen nation outlined in light
    const fine = this.scale > 9;
    for (let y = 0; y < H - 1; y++) for (let x = 0; x < W - 1; x++) {
      const i = y * W + x, a = ids[i];
      if (a <= 0 || kindSea[a]) continue;
      const r = ids[i + 1], d = ids[i + W];
      const oa = this.owner[a];
      const diffNation = (q: number) => q > 0 && !kindSea[q] && this.owner[q] !== oa;
      if (diffNation(r) || diffNation(d) || (r > 0 && kindSea[r]) || (d > 0 && kindSea[d])) px[i] = oa === this.selected ? bright.get(oa) ?? px[i] : border.get(oa) ?? px[i];
      else if (fine && ((r > 0 && r !== a) || (d > 0 && d !== a))) { const v = px[i]; px[i] = (255 << 24) | (((v >> 16) & 255) * 0.8 << 16) | (((v >> 8) & 255) * 0.8 << 8) | ((v & 255) * 0.8); }
    }
    if (this.heights && this.tab === 'planet') {
      const h = this.heights, hx = new Int32Array(W);
      for (let x = 0; x < W; x++) hx[x] = Math.floor((gx[x] / GW) * PAINT_W);
      for (let y = 0; y < H; y++) {
        if (gy[y] < 0) continue;
        const row = Math.floor((gy[y] / GH) * PAINT_H) * PAINT_W;
        for (let x = 0; x < W; x++) px[y * W + x] = HEIGHT_RAMP[h[row + hx[x]]];
      }
    }
    g.putImageData(img, 0, 0);
    if (this.heights && this.tab === 'planet') return;
    // names over the land, where they fit
    g.textAlign = 'center'; g.textBaseline = 'middle';
    for (const [id, ctr] of this.centres) {
      const n = this.nations.get(id);
      if (!n) continue;
      const size = Math.sqrt(ctr.area) / 111 * this.scale; // the land's rough width on screen
      if (size < 36) continue;
      let x = W / 2 + (ctr.lon - this.lon0) * this.scale;
      x = ((x % (360 * this.scale)) + 360 * this.scale) % (360 * this.scale); // the nearest copy round the world
      if (x > W + 100) x -= 360 * this.scale;
      const y = H / 2 - (ctr.lat - this.lat0) * this.scale;
      if (x < -100 || x > W + 100 || y < -20 || y > H + 20) continue;
      const fs = Math.max(10, Math.min(22, size / 7));
      g.font = `${id === this.selected ? 700 : 600} ${fs}px system-ui, sans-serif`;
      g.lineWidth = 3; g.strokeStyle = 'rgba(0,0,0,0.65)'; g.fillStyle = id === this.selected ? '#ffffff' : 'rgba(240,246,255,0.9)';
      const label = size > 120 ? n.name : n.short || n.name;
      g.strokeText(label, x, y); g.fillText(label, x, y);
    }
    // the capitals
    for (const n of this.nations.values()) {
      const e = this.sc.nations.find((x) => x.id === n.id);
      const capId = e?.capital !== undefined && this.owner[e.capital] === n.id ? e.capital : n.base && this.owner[n.base.capital] === n.id ? n.base.capital : undefined;
      const p = capId !== undefined ? this.provinces.get(capId) : undefined;
      if (!p || this.scale < 4) continue;
      let x = W / 2 + (p.label[0] - this.lon0) * this.scale;
      x = ((x % (360 * this.scale)) + 360 * this.scale) % (360 * this.scale);
      if (x > W + 50) x -= 360 * this.scale;
      const y = H / 2 - (p.label[1] - this.lat0) * this.scale;
      if (x < -10 || x > W + 10 || y < -10 || y > H + 10) continue;
      g.beginPath(); g.arc(x, y, n.id === this.selected ? 4.5 : 3, 0, Math.PI * 2);
      g.fillStyle = '#ffd166'; g.fill(); g.lineWidth = 1.2; g.strokeStyle = '#1a1206'; g.stroke();
    }
  }
}

/** Colours for painted heights (packed ABGR): the sea darker with depth; land green, then brown, then snow. */
const HEIGHT_RAMP = (() => {
  const out = new Uint32Array(256);
  const mix = (a: number[], b: number[], t: number) => a.map((v, i) => v + (b[i] - v) * t);
  for (let v = 0; v < 256; v++) {
    let c: number[];
    if (v < 128) c = mix([8, 24, 52], [52, 118, 168], Math.pow(v / 127, 2));
    else {
      const m = (v - 128) * 50;
      c = m < 400 ? mix([78, 128, 62], [128, 146, 76], m / 400) : m < 1800 ? mix([128, 146, 76], [150, 118, 78], (m - 400) / 1400) : m < 3500 ? mix([150, 118, 78], [120, 104, 92], (m - 1800) / 1700) : mix([120, 104, 92], [236, 238, 242], Math.min(1, (m - 3500) / 1500));
    }
    out[v] = (255 << 24) | (Math.round(c[2]) << 16) | (Math.round(c[1]) << 8) | Math.round(c[0]);
  }
  return out;
})();

/** Set one of an answer's effects from what the editor asks for (percentages become shares). */
function setFx(fx: Fx, k: string, v: number) {
  const f = fx as Record<string, unknown>;
  if (k === 'business' || k === 'public' || k === 'military') {
    fx.pillars = { ...fx.pillars, [k]: v || undefined };
    if (!Object.values(fx.pillars).some((x) => x)) delete fx.pillars;
  } else if (k === 'growth') {
    if (v) fx.mod = { days: 365, growth: v / 100 }; else delete fx.mod;
  } else if (k === 'treasury' || k === 'gdp' || k === 'pop') {
    if (v) f[k] = v / 100; else delete f[k];
  } else if (v) f[k] = Math.round(v); else delete f[k];
}
