/** Version helpers for the WebUI/Hub/Agent version display (#20). */

declare const __WEBUI_VERSION__: string | undefined;

/** Version baked in by vite.config.ts `define`. Falls back to 0.0.0 under plain Node tests. */
export function getWebuiVersion(): string {
  try {
    if (typeof __WEBUI_VERSION__ === 'string' && __WEBUI_VERSION__) return normalizeVersion(__WEBUI_VERSION__);
  } catch {
    // not defined in test environment
  }
  return '0.0.0';
}

export function normalizeVersion(raw?: string | null): string {
  if (!raw) return '';
  return String(raw).trim().replace(/^v/i, '');
}

export interface ParsedVersion {
  major: number;
  minor: number;
  patch: number;
}

/** Parses semver (ignoring pre-release/build suffixes). Returns null when not a version. */
export function parseSemver(raw?: string | null): ParsedVersion | null {
  const v = normalizeVersion(raw);
  if (!v) return null;
  const m = /^(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(v);
  if (!m) return null;
  return { major: Number(m[1]), minor: Number(m[2] ?? 0), patch: Number(m[3] ?? 0) };
}

/** Returns -1 / 0 / 1, or null when either side is not a version. */
export function compareVersions(a?: string | null, b?: string | null): number | null {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return null;
  if (pa.major !== pb.major) return pa.major < pb.major ? -1 : 1;
  if (pa.minor !== pb.minor) return pa.minor < pb.minor ? -1 : 1;
  if (pa.patch !== pb.patch) return pa.patch < pb.patch ? -1 : 1;
  return 0;
}

export type VersionStatus = 'ok' | 'below' | 'missing' | 'unknown';

/**
 * Compatibility judgement against a minimum version.
 * - below: a concrete version is older than `min` (red in the comparison panel).
 * - missing/unknown: no version reported, or no floor to compare against.
 */
export function evaluateVersionStatus(version?: string | null, min?: string | null): VersionStatus {
  const v = parseSemver(version);
  if (!v) return version ? 'unknown' : 'missing';
  const floor = parseSemver(min);
  if (!floor) return 'ok';
  return compareVersions(version, min) === -1 ? 'below' : 'ok';
}

/** True when Hub and WebUI report concrete but different versions (sidebar warning color). */
export function isVersionMismatch(hubVersion?: string | null, webuiVersion?: string | null): boolean {
  const cmp = compareVersions(hubVersion, webuiVersion);
  return cmp !== null && cmp !== 0;
}

export function formatVersionLabel(kind: 'Hub' | 'WebUI' | 'Agent' | 'hubctl', version?: string | null): string {
  const v = normalizeVersion(version);
  return `${kind} ${v ? `v${v}` : '—'}`;
}

/** Picks the agent version from the v0.2.2 `agent_version` field or the legacy `version` alias. */
export function pickAgentVersion(device: { agent_version?: string; version?: string }): string {
  return normalizeVersion(device.agent_version || device.version || '');
}
