export interface AutosaveSettings {
  mode: 'off' | 'timer' | 'blur';
  intervalSeconds: number;
  onSwitch: boolean;
}
export const defaultAutosave: Readonly<AutosaveSettings> = Object.freeze({
  mode: 'off',
  intervalSeconds: 30,
  onSwitch: false,
});

export function isAutosave(value: unknown): value is AutosaveSettings {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const { mode, intervalSeconds, onSwitch } = value as Record<string, unknown>;
  return (
    (mode === 'off' || mode === 'timer' || mode === 'blur') &&
    typeof onSwitch === 'boolean' &&
    typeof intervalSeconds === 'number' &&
    Number.isInteger(intervalSeconds) &&
    intervalSeconds >= 5 &&
    intervalSeconds <= 3600 &&
    Object.keys(value).every((key) => ['mode', 'intervalSeconds', 'onSwitch'].includes(key))
  );
}
