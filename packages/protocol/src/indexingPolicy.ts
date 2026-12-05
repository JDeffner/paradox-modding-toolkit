import { globMatch } from "./suppression";

export const indexingGroups = ["script", "localization", "gui", "assets"] as const;
export type IndexingGroup = (typeof indexingGroups)[number];
export type IndexingGroups = Partial<Record<IndexingGroup, boolean>>;
export interface IndexingPolicy {
  groups: Record<IndexingGroup, boolean>;
  exclude: string[];
}

/** Root-relative patterns, shared by all game and mod roots. */
export function normalizeIndexExclude(patterns: readonly string[] = []): string[] {
  return [
    ...new Set(
      patterns
        .map((pattern) =>
          pattern
            .trim()
            .replace(/\\/g, "/")
            .replace(/^(?:\.\/)+/, "")
            .replace(/^\/+/, "")
        )
        .filter(Boolean)
    ),
  ].sort();
}

export function normalizeIndexingPolicy(settings: {
  indexGroups?: IndexingGroups;
  indexExclude?: string[];
  indexAssets?: boolean;
}): IndexingPolicy {
  return {
    groups: {
      script: settings.indexGroups?.script !== false,
      localization: settings.indexGroups?.localization !== false,
      gui: settings.indexGroups?.gui !== false,
      assets: settings.indexAssets !== false && settings.indexGroups?.assets !== false,
    },
    exclude: normalizeIndexExclude(settings.indexExclude),
  };
}

/** Only the formats the existing background index understands. */
export function indexingGroupForExtension(extension: string): IndexingGroup | undefined {
  switch (extension.toLowerCase()) {
    case ".txt":
      return "script";
    case ".yml":
      return "localization";
    case ".gui":
      return "gui";
    case ".asset":
      return "assets";
    default:
      return undefined;
  }
}

export function shouldIndexFile(policy: IndexingPolicy, relativePath: string): boolean {
  const normalized = relativePath.replace(/\\/g, "/");
  if (normalized === ".." || normalized.startsWith("../") || /^(?:\/|[A-Za-z]:)/.test(normalized))
    return false;
  const extension = normalized.slice(normalized.lastIndexOf("."));
  const group = indexingGroupForExtension(extension);
  return (
    group !== undefined &&
    policy.groups[group] &&
    !policy.exclude.some((pattern) => globMatch(pattern, normalized))
  );
}

export function isIndexCoverageLimited(policy: IndexingPolicy): boolean {
  return policy.exclude.length > 0 || indexingGroups.some((group) => !policy.groups[group]);
}

export function indexCoverageMessage(policy: IndexingPolicy): string | undefined {
  if (!isIndexCoverageLimited(policy)) return undefined;
  const disabled = indexingGroups.filter((group) => !policy.groups[group]);
  const reasons = [
    ...(disabled.length ? [`disabled groups: ${disabled.join(", ")}`] : []),
    ...(policy.exclude.length ? [`${policy.exclude.length} exclusion pattern(s)`] : []),
  ];
  return `Limited workspace index (${reasons.join("; ")}). References and workspace symbols cover indexed and open files only. Missing-reference checks and workspace rename are unavailable.`;
}
