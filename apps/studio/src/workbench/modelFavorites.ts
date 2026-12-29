import { useTranslations } from 'use-intl';
import { useStore } from 'zustand';
import { createStore } from 'zustand/vanilla';
import { remembered } from '../pages/Workbench.tsx';

const favoriteKey = 'corral:model-favorites:v1';
const stored = remembered<unknown>(favoriteKey, []);
const favorites = createStore<string[]>(() =>
  Array.isArray(stored)
    ? [...new Set(stored.filter((id): id is string => typeof id === 'string'))]
    : [],
);
function toggleFavorite(id: string) {
  const current = favorites.getState();
  saveFavorites(current.includes(id) ? current.filter((item) => item !== id) : [...current, id]);
}
export function addModelFavorites(ids: string[]) {
  saveFavorites([...new Set([...favorites.getState(), ...ids])]);
}
function saveFavorites(next: string[]) {
  favorites.setState(next, true);
  try {
    localStorage.setItem(favoriteKey, JSON.stringify(next));
  } catch {}
}

export function useModelFavorites() {
  const t = useTranslations('Composer.modelPicker');
  return {
    favorites: useStore(favorites),
    toggleFavorite,
    favorite: (name: string, starred: boolean) => t(starred ? 'unfavorite' : 'favorite', { name }),
  };
}
