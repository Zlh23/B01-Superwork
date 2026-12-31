import type { DocumentChange } from "./documentComparison";

export function DocumentChangeMarker({ change }: { change?: DocumentChange }) {
  if (!change) return null;
  const marker = change === "added" ? "+" : change === "removed" ? "−" : "~";
  const label = change === "added" ? "新增" : change === "removed" ? "已移除" : "已修改";
  return <span className={`document-change-marker is-${change}`} title={label} aria-label={label}>{marker}</span>;
}
