import type { HrSample } from './types';

function extractHeartRatePairs(parsed: unknown): unknown[] {
  if (Array.isArray(parsed)) {
    return parsed;
  }

  if (parsed && typeof parsed === 'object') {
    const record = parsed as Record<string, unknown>;
    if (Array.isArray(record.heartRateValues)) {
      return record.heartRateValues;
    }

    // Search one level deeper in case a wrapper payload was pasted
    for (const value of Object.values(record)) {
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        const nested = value as Record<string, unknown>;
        if (Array.isArray(nested.heartRateValues)) {
          return nested.heartRateValues;
        }
      }
    }
  }

  throw new Error(
    'Ungültiges HR-JSON-Format: Erwartet wird ein Objekt mit "heartRateValues" oder ein [[timestamp, bpm], ...] Array.'
  );
}

/**
 * Parses Garmin dailyheartrate JSON (full network response or isolated heartRateValues array)
 * and normalizes timestamps to UTC full minutes (Math.floor(ts / 60000) * 60000).
 */
export function parseGarminHrJson(rawJsonText: string): {
  minuteMap: Map<number, number>;
  sortedSamples: HrSample[];
  totalValidSamples: number;
} {
  const trimmed = rawJsonText.trim();
  if (!trimmed) {
    throw new Error('Die HR-JSON-Eingabe ist leer.');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`JSON-Syntaxfehler in den Herzfrequenzdaten: ${detail}`);
  }

  const pairs = extractHeartRatePairs(parsed);
  const validSamples: HrSample[] = [];

  for (const entry of pairs) {
    if (!Array.isArray(entry) || entry.length < 2) {
      continue;
    }
    const rawTs = Number(entry[0]);
    const rawHr = entry[1];

    if (!Number.isFinite(rawTs) || rawHr === null || rawHr === undefined || rawHr === '') {
      continue;
    }

    const bpm = Number(rawHr);
    if (!Number.isFinite(bpm) || bpm <= 0 || bpm > 260) {
      continue;
    }

    // Garmin uses 13-digit Unix ms; convert 10-digit seconds defensively if encountered
    const timestampMs = rawTs < 1e11 ? rawTs * 1000 : rawTs;
    validSamples.push({ timestampMs, bpm: Math.round(bpm) });
  }

  if (validSamples.length === 0) {
    throw new Error(
      'Keine gültigen Herzfrequenz-Messwerte (> 0 BPM) im JSON gefunden. Prüfe, ob die Uhr während des Zeitraums getragen wurde.'
    );
  }

  validSamples.sort((a, b) => a.timestampMs - b.timestampMs);

  // Normalize to full minute buckets matching legacy addHR2csv.py behavior
  const minuteMap = new Map<number, number>();
  for (const sample of validSamples) {
    const minuteKey = Math.floor(sample.timestampMs / 60_000) * 60_000;
    if (!minuteMap.has(minuteKey)) {
      minuteMap.set(minuteKey, sample.bpm);
    }
  }

  return {
    minuteMap,
    sortedSamples: validSamples,
    totalValidSamples: validSamples.length,
  };
}
