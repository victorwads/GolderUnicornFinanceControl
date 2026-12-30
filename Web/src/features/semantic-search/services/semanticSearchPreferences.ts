import { ProjectStorage } from '@utils/ProjectStorage';

const ACCEPTED_KEY = 'semanticSearch.accepted';
const PAUSED_KEY = 'semanticSearch.paused';

function write(key: string, value: boolean): void {
  if (value) ProjectStorage.set(key, 'true');
  else ProjectStorage.remove(key);
}

/** Choices of this device. They are not synchronized and logout erases them. */
export const semanticSearchPreferences = {
  /** The user agreed to download the model here; without it the whole feature is off. */
  isAccepted: () => ProjectStorage.get(ACCEPTED_KEY) === 'true',
  setAccepted: (accepted: boolean) => write(ACCEPTED_KEY, accepted),
  isPaused: () => ProjectStorage.get(PAUSED_KEY) === 'true',
  setPaused: (paused: boolean) => write(PAUSED_KEY, paused),
};
