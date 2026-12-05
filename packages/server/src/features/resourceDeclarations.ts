/** Direct child block declarations in named resource groups, without game vocabulary. */
import { LineIndex, parseScript } from "../parser";

export function resourceDeclarationGroups(text: string): Map<string, Map<string, number>> {
  const groups = new Map<string, Map<string, number>>();
  const lines = new LineIndex(text);
  for (const group of parseScript(text).root.statements) {
    if (group.kind !== "assignment" || group.value?.kind !== "block") continue;
    const members = new Map<string, number>();
    for (const member of group.value.statements) {
      if (member.kind === "assignment" && member.value?.kind === "block")
        members.set(member.key.text, lines.positionAt(member.key.range.start).line);
    }
    groups.set(group.key.text, members);
  }
  return groups;
}
