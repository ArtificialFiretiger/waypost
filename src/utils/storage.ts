import { createSeedData } from '../data/seed';
import type { ClubBackupData, ClubData } from '../types';

const STORAGE_KEY = 'waypost-walking-group-v1';

export function loadClubData(): ClubData {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return createSeedData();
    const parsed = JSON.parse(raw) as Partial<ClubData>;
    if (!parsed || !Array.isArray(parsed.walks) || !Array.isArray(parsed.routes)) {
      return createSeedData();
    }
    return {
      walkerName:
        typeof parsed.walkerName === 'string' && parsed.walkerName.trim()
          ? parsed.walkerName.trim()
          : 'Guest Walker',
      walks: parsed.walks,
      routes: parsed.routes,
      unitSystem: parsed.unitSystem === 'mi' ? 'mi' : 'km',
    };
  } catch {
    return createSeedData();
  }
}

export function saveClubData(data: ClubData): boolean {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
    return true;
  } catch (err) {
    console.warn('Could not save club data to localStorage:', err);
    return false;
  }
}

export function exportClubJson(data: ClubBackupData): void {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `waypost-backup-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
