import { NaturalCubicSpline, clampAndRoundBpm } from './cubicSpline';
import { parseGarminHrJson } from './hrParser';
import type {
  ChartPoint,
  MergeOptions,
  MergeResult,
  PlausibilityWarning,
} from './types';

interface TrackpointRecord {
  index: number;
  lapIndex: number;
  trackIndex: number;
  startOffset: number;
  endOffset: number;
  rawXml: string;
  timeIso: string;
  timestampMs: number;
  lat: number | null;
  lon: number | null;
  altitude: number | null;
  distance: number | null;
  cadence: number | null;
  existingHr: number | null;
  anchorHr: number | null;
  finalHr: number;
  isAnchor: boolean;
}

interface LapSpan {
  lapIndex: number;
  startOffset: number;
  endOffset: number;
  trackpointIndices: number[];
}

function extractTagText(xmlFragment: string, tagName: string): string | null {
  const regex = new RegExp(
    `<(?:[a-zA-Z0-9_]+:)?${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/(?:[a-zA-Z0-9_]+:)?${tagName}>`,
    'i'
  );
  const match = regex.exec(xmlFragment);
  return match ? match[1].trim() : null;
}

function extractNumericTag(xmlFragment: string, tagName: string): number | null {
  const raw = extractTagText(xmlFragment, tagName);
  if (raw === null || raw === '') {
    return null;
  }
  const num = Number(raw);
  return Number.isFinite(num) ? num : null;
}

function extractExistingHr(trackpointXml: string): number | null {
  const hrBlockMatch =
    /<(?:[a-zA-Z0-9_]+:)?HeartRateBpm(?:\s[^>]*)?>([\s\S]*?)<\/(?:[a-zA-Z0-9_]+:)?HeartRateBpm>/i.exec(
      trackpointXml
    );
  if (!hrBlockMatch) {
    return null;
  }
  return extractNumericTag(hrBlockMatch[1], 'Value');
}

function detectChildIndent(trackpointXml: string): string {
  const match = /\n([ \t]+)<[a-zA-Z0-9_:-]+/.exec(trackpointXml);
  return match ? match[1] : '            ';
}

function detectUnitIndent(childIndent: string): string {
  if (childIndent.startsWith('\t')) {
    return '\t';
  }
  return '  ';
}

/**
 * Injects or updates <HeartRateBpm><Value>...</Value></HeartRateBpm> inside a <Trackpoint>
 * in strict XSD order (after <Cadence>, before <SensorState> / <Extensions>),
 * leaving all other elements, attributes, and extensions completely intact.
 */
function injectHeartRateIntoTrackpoint(trackpointXml: string, bpm: number): string {
  const hrBlockRegex =
    /(<(?:[a-zA-Z0-9_]+:)?HeartRateBpm(?:\s[^>]*)?>)([\s\S]*?)(<\/(?:[a-zA-Z0-9_]+:)?HeartRateBpm>)/i;
  const existingMatch = hrBlockRegex.exec(trackpointXml);

  if (existingMatch) {
    const updatedInner = existingMatch[2].replace(
      /(<(?:[a-zA-Z0-9_]+:)?Value(?:\s[^>]*)?>)[\s\S]*?(<\/(?:[a-zA-Z0-9_]+:)?Value>)/i,
      `$1${bpm}$2`
    );
    return (
      trackpointXml.slice(0, existingMatch.index) +
      existingMatch[1] +
      updatedInner +
      existingMatch[3] +
      trackpointXml.slice(existingMatch.index + existingMatch[0].length)
    );
  }

  const indent = detectChildIndent(trackpointXml);
  const unit = detectUnitIndent(indent);
  const hrElement = `\n${indent}<HeartRateBpm>\n${indent}${unit}<Value>${bpm}</Value>\n${indent}</HeartRateBpm>`;

  // 1. Insert immediately after </Cadence> if present
  const cadenceCloseRegex = /<\/(?:[a-zA-Z0-9_]+:)?Cadence>/i;
  const cadenceMatch = cadenceCloseRegex.exec(trackpointXml);
  if (cadenceMatch) {
    const insertPos = cadenceMatch.index + cadenceMatch[0].length;
    return trackpointXml.slice(0, insertPos) + hrElement + trackpointXml.slice(insertPos);
  }

  // 2. Otherwise insert immediately before <SensorState> or <Extensions>
  const beforeExtRegex = /\n?[ \t]*<(?:[a-zA-Z0-9_]+:)?(?:SensorState|Extensions)(?:\s|>)/i;
  const extMatch = beforeExtRegex.exec(trackpointXml);
  if (extMatch) {
    return trackpointXml.slice(0, extMatch.index) + hrElement + trackpointXml.slice(extMatch.index);
  }

  // 3. Fallback: insert immediately before closing </Trackpoint>
  const closeTpRegex = /\n?[ \t]*<\/(?:[a-zA-Z0-9_]+:)?Trackpoint>/i;
  const closeMatch = closeTpRegex.exec(trackpointXml);
  if (closeMatch) {
    return trackpointXml.slice(0, closeMatch.index) + hrElement + trackpointXml.slice(closeMatch.index);
  }

  return trackpointXml;
}

function updateLapHrSummary(lapXml: string, avgHr: number, maxHr: number): string {
  let updated = lapXml;

  const avgRegex =
    /(<(?:[a-zA-Z0-9_]+:)?AverageHeartRateBpm(?:\s[^>]*)?>[\s\S]*?<(?:[a-zA-Z0-9_]+:)?Value(?:\s[^>]*)?>)[\s\S]*?(<\/(?:[a-zA-Z0-9_]+:)?Value>[\s\S]*?<\/(?:[a-zA-Z0-9_]+:)?AverageHeartRateBpm>)/i;
  const maxRegex =
    /(<(?:[a-zA-Z0-9_]+:)?MaximumHeartRateBpm(?:\s[^>]*)?>[\s\S]*?<(?:[a-zA-Z0-9_]+:)?Value(?:\s[^>]*)?>)[\s\S]*?(<\/(?:[a-zA-Z0-9_]+:)?Value>[\s\S]*?<\/(?:[a-zA-Z0-9_]+:)?MaximumHeartRateBpm>)/i;

  const hasAvg = avgRegex.test(updated);
  const hasMax = maxRegex.test(updated);

  if (hasAvg) {
    updated = updated.replace(avgRegex, `$1${avgHr}$2`);
  }
  if (hasMax) {
    updated = updated.replace(maxRegex, `$1${maxHr}$2`);
  }

  if (!hasAvg || !hasMax) {
    const indent = detectChildIndent(updated);
    const unit = detectUnitIndent(indent);
    let insertSnippet = '';
    if (!hasAvg) {
      insertSnippet += `\n${indent}<AverageHeartRateBpm>\n${indent}${unit}<Value>${avgHr}</Value>\n${indent}</AverageHeartRateBpm>`;
    }
    if (!hasMax) {
      insertSnippet += `\n${indent}<MaximumHeartRateBpm>\n${indent}${unit}<Value>${maxHr}</Value>\n${indent}</MaximumHeartRateBpm>`;
    }

    // XSD sequence in ActivityLap_t places Average/MaximumHeartRateBpm right before <Intensity>
    const intensityRegex = /\n?[ \t]*<(?:[a-zA-Z0-9_]+:)?Intensity(?:\s|>)/i;
    const intensityMatch = intensityRegex.exec(updated);
    if (intensityMatch) {
      updated =
        updated.slice(0, intensityMatch.index) +
        insertSnippet +
        updated.slice(intensityMatch.index);
    }
  }

  return updated;
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function buildGpxXml(
  activityName: string,
  activityStartIso: string,
  trackpoints: TrackpointRecord[]
): string | null {
  const gpsPoints = trackpoints.filter((tp) => tp.lat !== null && tp.lon !== null);
  if (gpsPoints.length === 0) {
    return null;
  }

  // Group GPS trackpoints by (lapIndex, trackIndex) to preserve segments
  const segments = new Map<string, TrackpointRecord[]>();
  for (const tp of gpsPoints) {
    const segKey = `${tp.lapIndex}:${tp.trackIndex}`;
    let list = segments.get(segKey);
    if (!list) {
      list = [];
      segments.set(segKey, list);
    }
    list.push(tp);
  }

  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<gpx version="1.1" creator="TCX HeartRate Merger" xmlns="http://www.topografix.com/GPX/1/1" xmlns:gpxtpx="http://www.garmin.com/xmlschemas/TrackPointExtension/v1" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="http://www.topografix.com/GPX/1/1 http://www.topografix.com/GPX/1/1/gpx.xsd">',
    '  <metadata>',
    `    <name>${escapeXml(activityName)}</name>`,
    `    <time>${escapeXml(activityStartIso)}</time>`,
    '  </metadata>',
    '  <trk>',
    `    <name>${escapeXml(activityName)}</name>`,
  ];

  for (const segPoints of segments.values()) {
    lines.push('    <trkseg>');
    for (const tp of segPoints) {
      lines.push(`      <trkpt lat="${tp.lat}" lon="${tp.lon}">`);
      if (tp.altitude !== null) {
        lines.push(`        <ele>${tp.altitude}</ele>`);
      }
      lines.push(`        <time>${escapeXml(tp.timeIso)}</time>`);
      lines.push('        <extensions>');
      lines.push('          <gpxtpx:TrackPointExtension>');
      lines.push(`            <gpxtpx:hr>${tp.finalHr}</gpxtpx:hr>`);
      if (tp.cadence !== null) {
        lines.push(`            <gpxtpx:cad>${Math.round(tp.cadence)}</gpxtpx:cad>`);
      }
      lines.push('          </gpxtpx:TrackPointExtension>');
      lines.push('        </extensions>');
      lines.push('      </trkpt>');
    }
    lines.push('    </trkseg>');
  }

  lines.push('  </trk>');
  lines.push('</gpx>');
  return lines.join('\n');
}

function formatUtcDate(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function detectTimezoneHourShift(
  trackpoints: TrackpointRecord[],
  hrMinuteMap: Map<number, number>
): number | null {
  for (let shiftHours = -12; shiftHours <= 12; shiftHours++) {
    if (shiftHours === 0) continue;
    const shiftMs = shiftHours * 3_600_000;
    let hits = 0;
    for (const tp of trackpoints) {
      const shiftedMin = Math.floor((tp.timestampMs + shiftMs) / 60_000) * 60_000;
      if (hrMinuteMap.has(shiftedMin)) {
        hits++;
        if (hits >= 3) {
          return shiftHours;
        }
      }
    }
  }
  return null;
}

export function mergeHeartRateIntoTcx(
  tcxContent: string,
  hrJsonContent: string,
  options: MergeOptions
): MergeResult {
  const xml = tcxContent.trim();
  if (!xml) {
    throw new Error('Die TCX-Datei ist leer.');
  }

  // 1. TCX Validator & Namespace Check
  const rootMatch = /<(?:[a-zA-Z0-9_]+:)?TrainingCenterDatabase\b([^>]*)>/i.exec(xml);
  if (!rootMatch) {
    throw new Error(
      'Ungültige TCX-Datei: Root-Element <TrainingCenterDatabase> nicht gefunden.'
    );
  }
  if (!rootMatch[1].includes('TrainingCenterDatabase/v2')) {
    throw new Error(
      'Ungültiges TCX-Schema: Erwartet wird der Garmin Namespace "TrainingCenterDatabase/v2".'
    );
  }

  if (!/<(?:[a-zA-Z0-9_]+:)?Activities\b/i.test(xml)) {
    throw new Error('Ungültige TCX-Datei: Kein <Activities>-Element vorhanden.');
  }

  const activityMatch = /<(?:[a-zA-Z0-9_]+:)?Activity\b([^>]*)>/i.exec(xml);
  if (!activityMatch) {
    throw new Error('Ungültige TCX-Datei: Kein <Activity>-Element vorhanden.');
  }

  const sportMatch = /\bSport\s*=\s*["']([^"']+)["']/i.exec(activityMatch[1]);
  const sport = sportMatch ? sportMatch[1] : 'Activity';
  const activityId = extractTagText(xml, 'Id') || 'Garmin Activity';

  // 2. Parse HR JSON
  const { minuteMap, sortedSamples, totalValidSamples } = parseGarminHrJson(hrJsonContent);

  // 3. Collect all Laps, Tracks, and Trackpoints across the entire hierarchy
  const lapRegex = /<(?:[a-zA-Z0-9_]+:)?Lap\b[^>]*>[\s\S]*?<\/(?:[a-zA-Z0-9_]+:)?Lap>/gi;
  const trackRegex = /<(?:[a-zA-Z0-9_]+:)?Track\b[^>]*>[\s\S]*?<\/(?:[a-zA-Z0-9_]+:)?Track>/gi;
  const tpRegex = /<(?:[a-zA-Z0-9_]+:)?Trackpoint\b[^>]*>[\s\S]*?<\/(?:[a-zA-Z0-9_]+:)?Trackpoint>/gi;

  const trackpoints: TrackpointRecord[] = [];
  const laps: LapSpan[] = [];

  let lapMatch: RegExpExecArray | null;
  let lapCounter = 0;

  while ((lapMatch = lapRegex.exec(xml)) !== null) {
    const lapStart = lapMatch.index;
    const lapEnd = lapStart + lapMatch[0].length;
    const lapXml = lapMatch[0];
    const lapTpIndices: number[] = [];

    trackRegex.lastIndex = 0;
    let trackMatch: RegExpExecArray | null;
    let trackCounter = 0;

    while ((trackMatch = trackRegex.exec(lapXml)) !== null) {
      const trackOffsetInXml = lapStart + trackMatch.index;
      const trackXml = trackMatch[0];

      tpRegex.lastIndex = 0;
      let tpMatch: RegExpExecArray | null;

      while ((tpMatch = tpRegex.exec(trackXml)) !== null) {
        const tpXml = tpMatch[0];
        const tpStart = trackOffsetInXml + tpMatch.index;
        const tpEnd = tpStart + tpXml.length;

        const timeIso = extractTagText(tpXml, 'Time');
        if (!timeIso) {
          throw new Error(
            `Trackpoint #${trackpoints.length + 1} enthält keinen gültigen <Time>-Zeitstempel.`
          );
        }

        const timestampMs = Date.parse(timeIso);
        if (!Number.isFinite(timestampMs)) {
          throw new Error(
            `Trackpoint #${trackpoints.length + 1} hat ein ungültiges ISO-8601-Zeitformat: "${timeIso}".`
          );
        }

        const tpIndex = trackpoints.length;
        lapTpIndices.push(tpIndex);

        trackpoints.push({
          index: tpIndex,
          lapIndex: lapCounter,
          trackIndex: trackCounter,
          startOffset: tpStart,
          endOffset: tpEnd,
          rawXml: tpXml,
          timeIso,
          timestampMs,
          lat: extractNumericTag(tpXml, 'LatitudeDegrees'),
          lon: extractNumericTag(tpXml, 'LongitudeDegrees'),
          altitude: extractNumericTag(tpXml, 'AltitudeMeters'),
          distance: extractNumericTag(tpXml, 'DistanceMeters'),
          cadence: extractNumericTag(tpXml, 'Cadence'),
          existingHr: extractExistingHr(tpXml),
          anchorHr: null,
          finalHr: 0,
          isAnchor: false,
        });
      }
      trackCounter++;
    }

    laps.push({
      lapIndex: lapCounter,
      startOffset: lapStart,
      endOffset: lapEnd,
      trackpointIndices: lapTpIndices,
    });
    lapCounter++;
  }

  if (trackpoints.length === 0) {
    throw new Error('Die TCX-Datei enthält keine <Trackpoint>-Einträge.');
  }

  // Ensure chronological order for interpolation while preserving XML offsets
  const chronoTrackpoints = [...trackpoints].sort((a, b) => a.timestampMs - b.timestampMs);

  // 4. Match Garmin Watch HR samples to the first trackpoint of each full UTC minute
  const consumedMinutes = new Set<number>();
  let matchedWatchCount = 0;

  for (const tp of chronoTrackpoints) {
    if (!options.overwriteExistingHr && tp.existingHr !== null) {
      tp.anchorHr = tp.existingHr;
      tp.isAnchor = true;
      continue;
    }

    const minuteKey = Math.floor(tp.timestampMs / 60_000) * 60_000;
    if (!consumedMinutes.has(minuteKey) && minuteMap.has(minuteKey)) {
      const watchBpm = minuteMap.get(minuteKey)!;
      tp.anchorHr = watchBpm;
      tp.isAnchor = true;
      consumedMinutes.add(minuteKey);
      matchedWatchCount++;
    }
  }

  // Plausibility check: Zero overlap diagnostics
  const anchorPoints = chronoTrackpoints.filter((tp) => tp.anchorHr !== null);
  if (anchorPoints.length === 0) {
    const tcxStartMs = chronoTrackpoints[0].timestampMs;
    const tcxEndMs = chronoTrackpoints[chronoTrackpoints.length - 1].timestampMs;
    const hrStartMs = sortedSamples[0].timestampMs;
    const hrEndMs = sortedSamples[sortedSamples.length - 1].timestampMs;

    const hourShift = detectTimezoneHourShift(chronoTrackpoints, minuteMap);
    if (hourShift !== null) {
      const sign = hourShift > 0 ? '+' : '';
      throw new Error(
        `Zeitzonen-Mismatch erkannt: Keine direkten Treffer, aber mit einer Verschiebung von ${sign}${hourShift} Stunde(n) stimmen Zeitstempel überein. Prüfe die UTC-Zeitstempel in TCX (${new Date(tcxStartMs).toISOString()}) vs. HR-JSON (${new Date(hrStartMs).toISOString()}).`
      );
    }

    throw new Error(
      `Keine zeitliche Überschneidung zwischen TCX-Aktivität (${formatUtcDate(tcxStartMs)} bis ${formatUtcDate(tcxEndMs)} UTC) und HR-JSON (${formatUtcDate(hrStartMs)} bis ${formatUtcDate(hrEndMs)} UTC) gefunden.`
    );
  }

  // Deduplicate anchor knots with identical timestamps (defensive)
  const knotTimesSec: number[] = [];
  const knotValuesBpm: number[] = [];
  for (const tp of anchorPoints) {
    const tSec = tp.timestampMs / 1000;
    if (knotTimesSec.length === 0 || tSec > knotTimesSec[knotTimesSec.length - 1]) {
      knotTimesSec.push(tSec);
      knotValuesBpm.push(tp.anchorHr!);
    }
  }

  const warnings: PlausibilityWarning[] = [];
  let interpolationMethod: MergeStats['interpolationMethod'] = 'cubic-spline';

  if (knotTimesSec.length === 1) {
    interpolationMethod = 'constant-fallback';
    warnings.push({
      level: 'warning',
      code: 'SINGLE_ANCHOR_FALLBACK',
      message:
        'Nur 1 übereinstimmender HR-Stützpunkt gefunden. Alle Trackpoints wurden mit diesem konstanten Wert befüllt.',
    });
  } else if (knotTimesSec.length < 4) {
    interpolationMethod = 'linear-fallback';
    warnings.push({
      level: 'warning',
      code: 'LINEAR_FALLBACK',
      message: `Nur ${knotTimesSec.length} HR-Stützpunkte gefunden (mindestens 4 für Cubic Spline erforderlich). Automatischer Fallback auf lineare Interpolation aktiviert.`,
    });
  }

  // Check partial coverage
  const firstAnchorMs = knotTimesSec[0] * 1000;
  const lastAnchorMs = knotTimesSec[knotTimesSec.length - 1] * 1000;
  const totalDurationMs = Math.max(
    1,
    chronoTrackpoints[chronoTrackpoints.length - 1].timestampMs - chronoTrackpoints[0].timestampMs
  );
  const coveredMs = Math.max(0, lastAnchorMs - firstAnchorMs);
  if (totalDurationMs > 300_000 && coveredMs / totalDurationMs < 0.5) {
    warnings.push({
      level: 'warning',
      code: 'PARTIAL_COVERAGE',
      message:
        'Die Watch-Herzfrequenzdaten decken weniger als 50 % der Aktivitätsdauer ab. Randbereiche vor dem ersten bzw. nach dem letzten Messpunkt wurden konstant fortgeschrieben.',
    });
  }

  // 5. Run Natural Cubic Spline Solver (O(n) Thomas algorithm)
  const spline = new NaturalCubicSpline(
    Float64Array.from(knotTimesSec),
    Float64Array.from(knotValuesBpm)
  );

  let interpolatedCount = 0;
  let clampedPointsCount = 0;
  let minHr = Infinity;
  let maxHr = -Infinity;
  let sumHr = 0;

  for (const tp of chronoTrackpoints) {
    if (tp.anchorHr !== null) {
      tp.finalHr = tp.anchorHr;
    } else {
      const evaluated = spline.evaluate(tp.timestampMs / 1000);
      const { value, wasClamped } = clampAndRoundBpm(evaluated, 30, 230);
      tp.finalHr = value;
      if (wasClamped) {
        clampedPointsCount++;
      }
      interpolatedCount++;
    }

    if (tp.finalHr < minHr) minHr = tp.finalHr;
    if (tp.finalHr > maxHr) maxHr = tp.finalHr;
    sumHr += tp.finalHr;
  }

  if (clampedPointsCount > 0) {
    warnings.push({
      level: 'info',
      code: 'SPLINE_OVERSHOOT_CLAMPED',
      message: `${clampedPointsCount} interpolierte Punkte wurden auf physiologische Grenzen (30–230 BPM) begrenzt, um Spline-Überschwinger zu vermeiden.`,
    });
  }

  // 6. Reconstruct TCX XML in strict XSD order without losing Laps, Tracks, or Extensions
  // Build map from lapIndex -> LapSpan for efficient lap-scoped offset replacement
  const lapByIndex = new Map<number, LapSpan>();
  for (const lap of laps) {
    lapByIndex.set(lap.lapIndex, lap);
  }

  // Group trackpoints by lapIndex in original document offset order
  const tpsByLap = new Map<number, TrackpointRecord[]>();
  for (const tp of trackpoints) {
    let list = tpsByLap.get(tp.lapIndex);
    if (!list) {
      list = [];
      tpsByLap.set(tp.lapIndex, list);
    }
    list.push(tp);
  }

  let outputTcx = '';
  let xmlCursor = 0;

  for (const lap of laps) {
    // Copy everything before this <Lap> verbatim
    outputTcx += xml.slice(xmlCursor, lap.startOffset);

    const lapTps = tpsByLap.get(lap.lapIndex) || [];
    let rebuiltLap = '';
    let lapCursor = lap.startOffset;

    for (const tp of lapTps) {
      rebuiltLap += xml.slice(lapCursor, tp.startOffset);
      rebuiltLap += injectHeartRateIntoTrackpoint(tp.rawXml, tp.finalHr);
      lapCursor = tp.endOffset;
    }
    rebuiltLap += xml.slice(lapCursor, lap.endOffset);

    if (options.updateLapSummaries && lapTps.length > 0) {
      let lapSum = 0;
      let lapMax = -Infinity;
      for (const tp of lapTps) {
        lapSum += tp.finalHr;
        if (tp.finalHr > lapMax) lapMax = tp.finalHr;
      }
      const lapAvg = Math.round(lapSum / lapTps.length);
      rebuiltLap = updateLapHrSummary(rebuiltLap, lapAvg, lapMax);
    }

    outputTcx += rebuiltLap;
    xmlCursor = lap.endOffset;
  }

  // Copy everything after the last </Lap> verbatim (Author, Footer, etc.)
  outputTcx += xml.slice(xmlCursor);

  // 7. Build optional GPX 1.1 export
  const activityStartIso = chronoTrackpoints[0].timeIso;
  const gpxXml = buildGpxXml(`${sport} (${activityId})`, activityStartIso, chronoTrackpoints);

  const hasGpsData = gpxXml !== null;
  const durationSeconds = Math.max(
    0,
    Math.round(
      (chronoTrackpoints[chronoTrackpoints.length - 1].timestampMs -
        chronoTrackpoints[0].timestampMs) /
        1000
    )
  );

  const chartPoints: ChartPoint[] = chronoTrackpoints.map((tp) => ({
    timeMs: tp.timestampMs,
    bpm: tp.finalHr,
    isAnchor: tp.isAnchor,
    distanceMeters: tp.distance,
    altitudeMeters: tp.altitude,
  }));

  return {
    tcxXml: outputTcx,
    gpxXml,
    warnings,
    chartPoints,
    stats: {
      sport,
      activityId,
      totalTrackpoints: chronoTrackpoints.length,
      matchedAnchorCount: matchedWatchCount,
      interpolatedCount,
      totalWatchSamplesInJson: totalValidSamples,
      minHr,
      avgHr: Math.round(sumHr / chronoTrackpoints.length),
      maxHr,
      lapCount: laps.length,
      durationSeconds,
      hasGpsData,
      interpolationMethod,
      clampedPointsCount,
    },
  };
}
