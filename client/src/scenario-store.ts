// Scenarios kept in this browser (or the desktop app), by name, and to and from files.
import { parseScenario, type Scenario } from '../../shared/scenario';

const KEY = 'sov.scenarios';

function all(): Record<string, Scenario> {
  try { return JSON.parse(localStorage.getItem(KEY) ?? '{}') ?? {}; } catch { return {}; }
}

export function listScenarios(): Scenario[] {
  return Object.values(all()).sort((a, b) => a.name.localeCompare(b.name));
}

export function getScenario(name: string): Scenario | undefined { return all()[name]; }

/** Keep a scenario under its name. False when there is no room left. */
export function saveScenario(sc: Scenario, oldName?: string): boolean {
  const list = all();
  if (oldName && oldName !== sc.name) delete list[oldName];
  list[sc.name] = sc;
  try { localStorage.setItem(KEY, JSON.stringify(list)); return true; } catch { return false; }
}

export function deleteScenario(name: string) {
  const list = all();
  delete list[name];
  try { localStorage.setItem(KEY, JSON.stringify(list)); } catch { /* storage blocked */ }
}

/** Offer the scenario as a file to keep or share. */
export function exportScenario(sc: Scenario) {
  const blob = new Blob([JSON.stringify(sc, null, 1)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${sc.name.replace(/[^\p{L}\p{N} _-]/gu, '').trim() || 'scenario'}.scenario.json`;
  document.body.appendChild(a); a.click(); a.remove();
  window.setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

/** Ask for a scenario file; resolves with it, or a reason it could not be read. */
export function importScenario(): Promise<Scenario | string> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json,application/json';
    input.onchange = async () => {
      const f = input.files?.[0];
      if (!f) return resolve('No file chosen.');
      if (f.size > 8_000_000) return resolve('That file is too large to be a scenario.');
      resolve(parseScenario(await f.text()));
    };
    input.click();
  });
}
