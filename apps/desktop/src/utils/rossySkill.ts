import skillMarkdown from "../../../../packages/skill/rossy-collab/SKILL.md?raw";

export const ROSSY_COLLAB_SKILL_MD: string = skillMarkdown;

export function downloadRossySkillFile(filename = "SKILL.md"): void {
  if (typeof document === "undefined" || typeof URL === "undefined") return;
  const blob = new Blob([ROSSY_COLLAB_SKILL_MD], { type: "text/markdown;charset=utf-8" });
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = objectUrl;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
}
