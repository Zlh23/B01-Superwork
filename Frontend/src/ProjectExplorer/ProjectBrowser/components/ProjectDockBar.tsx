"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import type { LocalProjectOption } from "../../../../../Backend/src/ProjectData/ProjectStorage/localWorkspaceContract";

type Props = {
  projects: LocalProjectOption[];
  selected: string;
  loading: boolean;
  listError?: string;
  onSelect: (name: string) => void;
};

/** 嵌在「项目概览」标题栏内的项目下拉。 */
export function ProjectDockBar({ projects, selected, loading, listError = "", onSelect }: Props) {
  const current = projects.find(project => project.id === selected);
  const groups = new Map<string, LocalProjectOption[]>();
  const roots: LocalProjectOption[] = [];
  for (const project of projects) {
    const folder = project.folders?.[0];
    if (!folder) roots.push(project);
    else {
      if (!groups.has(folder)) groups.set(folder, []);
      groups.get(folder)!.push(project);
    }
  }
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const tree = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ left: number; top: number; maxHeight: number }>();
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const open = Boolean(position);
  function show() {
    const rect = trigger.current!.getBoundingClientRect();
    const top = rect.bottom + 4;
    setPosition({ left: Math.max(12, Math.min(rect.left, window.innerWidth - 304)), top, maxHeight: Math.min(360, window.innerHeight - top - 12) });
    setExpanded(new Set(current?.folders));
  }
  function close() {
    setPosition(undefined);
    trigger.current?.focus();
  }
  useEffect(() => {
    if (!open) return;
    const menu = tree.current!;
    const active = menu.querySelector<HTMLElement>('[aria-selected="true"]') ?? menu.querySelector<HTMLElement>("button");
    active?.focus();
    active?.scrollIntoView?.({ block: "nearest" });
    function outside(event: Event) {
      if (!menu.contains(event.target as Node) && !trigger.current?.contains(event.target as Node)) setPosition(undefined);
    }
    const resize = () => setPosition(undefined);
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    window.addEventListener("resize", resize);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
      window.removeEventListener("resize", resize);
    };
  }, [open]);
  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    const items = Array.from(event.currentTarget.querySelectorAll("button"));
    const item = event.target as HTMLButtonElement;
    const index = items.indexOf(item);
    const expanded = item.getAttribute("aria-expanded");
    switch (event.key) {
      case "ArrowUp": items[Math.max(0, index - 1)]?.focus(); break;
      case "ArrowDown": items[index + 1]?.focus(); break;
      case "Home": items[0]?.focus(); break;
      case "End": items.at(-1)?.focus(); break;
      case "ArrowRight":
        if (expanded === "false") item.click();
        else if (expanded === "true") items[index + 1]?.focus();
        break;
      case "ArrowLeft":
        if (expanded === "true") item.click();
        else if (item.getAttribute("aria-level") === "2") item.closest('[role="group"]')?.parentElement?.querySelector("button")?.focus();
        break;
      case "Escape": close(); break;
      case "Tab": close(); return;
      default: return;
    }
    event.preventDefault();
    event.stopPropagation();
  }
  function projectRow(project: LocalProjectOption) {
    return <button type="button" key={project.id} className="project-dock-option" role="treeitem"
      aria-selected={selected === project.id} aria-level={project.folders?.length ? 2 : 1} tabIndex={-1}
      title={project.id} onClick={() => { close(); if (project.id !== selected) onSelect(project.id); }}>
      <span>{project.name}</span>{selected === project.id && <span aria-hidden="true">✓</span>}
    </button>;
  }
  return (
    <div className="project-dock-inline" role="group" aria-label="选择项目" aria-busy={loading}>
      <div className="project-dock-picker">
        <button type="button" className="project-dock-select" ref={trigger} aria-label="项目" aria-haspopup="tree"
          aria-expanded={open} aria-controls={open ? id : undefined} onClick={open ? close : show}
          onKeyDown={event => { if (event.key === "ArrowDown") { event.preventDefault(); show(); } }}>
          <span>{current?.name ?? "选择项目"}</span><span aria-hidden="true">▾</span>
        </button>
      </div>
      {position && createPortal(
        <div id={id} role="tree" aria-label="项目目录" ref={tree} className="project-dock-options" style={position} onKeyDown={navigate}>
          {Array.from(groups.keys()).sort((a, b) => a.localeCompare(b, "zh-CN")).map(folder => {
            const visible = expanded.has(folder);
            const children = groups.get(folder)!;
            return <div key={folder} role="none">
              <button type="button" className="project-dock-option project-folder" role="treeitem" tabIndex={-1}
                aria-level={1} aria-selected={false} aria-expanded={visible} aria-label={folder} onClick={() => {
                  const next = new Set(expanded);
                  if (visible) next.delete(folder); else next.add(folder);
                  setExpanded(next);
                }}>
                <span aria-hidden="true">{visible ? "▾" : "▸"}</span><span>{folder}</span><small>{children.length}</small>
              </button>
              {visible && <div role="group" aria-label={folder}>{children.map(projectRow)}</div>}
            </div>;
          })}
          {roots.map(projectRow)}
        </div>, document.body)}
      {loading ? <span className="project-dock-status" role="status">加载中…</span> : null}
      {listError ? <span className="project-dock-error" role="alert">{listError} · 正在自动重试</span> : null}
    </div>
  );
}
