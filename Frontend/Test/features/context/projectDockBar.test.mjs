import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ProjectDockBar } from '../../../src/ProjectExplorer/ProjectBrowser/components/ProjectDockBar.tsx';

test('ProjectDockBar exposes project choices and the selected project', () => {
  const html = renderToStaticMarkup(React.createElement(ProjectDockBar, {
    projects: [{ id: 'alpha', name: 'Alpha' }, { id: 'beta', name: 'Beta' }],
    selected: 'beta',
    loading: false,
    onSelect: () => {},
  }));
  assert.match(html, /aria-label="选择项目"/);
  assert.match(html, /aria-haspopup="tree"/);
  assert.match(html, /<span>Beta<\/span>/);
  assert.doesNotMatch(html, /<option/);
});

test('ProjectDockBar exposes loading and list failures without hiding project choices', () => {
  const html = renderToStaticMarkup(React.createElement(ProjectDockBar, {
    projects: [{ id: 'alpha', name: 'Alpha' }],
    selected: '',
    loading: true,
    listError: '读取项目失败',
    onSelect: () => {},
  }));
  assert.match(html, /aria-busy="true"/);
  assert.match(html, /role="status"/);
  assert.match(html, /role="alert"/);
  assert.match(html, /读取项目失败/);
  assert.match(html, /aria-haspopup="tree"/);
  assert.match(html, /<span>选择项目<\/span>/);
});

test("项目选择器展开和折叠一级文件夹，只有项目会触发选择", async t => {
  const { JSDOM } = await import("jsdom");
  const { createRoot } = await import("react-dom/client");
  const { act } = React;
  const dom = new JSDOM('<div id="root"></div>', { pretendToBeVisual: true });
  const saved = new Map();
  for (const key of ["window", "document", "HTMLElement", "Node", "IS_REACT_ACT_ENVIRONMENT"]) {
    saved.set(key, globalThis[key]);
    globalThis[key] = key === "IS_REACT_ACT_ENVIRONMENT" ? true : dom.window[key];
  }
  const root = createRoot(document.getElementById("root"));
  t.after(async () => {
    await act(async () => root.unmount());
    dom.window.close();
    for (const [key, value] of saved) globalThis[key] = value;
  });
  const selected = [];
  const projects = [
    { id: "alpha", name: "Alpha", folders: [] },
    { id: "beta", name: "Beta", folders: ["研发"] },
    { id: "gamma", name: "Gamma", folders: ["服务端"] },
  ];
  await act(async () => root.render(React.createElement(ProjectDockBar, {
    projects, selected: "alpha", loading: false, onSelect: id => selected.push(id),
  })));
  const button = document.querySelector(".project-dock-select");
  const click = async element => act(async () => element.click());
  const row = label => [...document.querySelectorAll(".project-dock-option")].find(item => item.textContent.includes(label));
  await click(button);
  assert.ok(row("研发"));
  assert.ok(!row("Beta"));
  await click(row("研发"));
  assert.ok(row("Beta"));
  assert.ok(!row("Gamma"));
  await click(row("研发"));
  assert.ok(!row("Beta"));
  assert.deepEqual(selected, []);
  await click(row("研发"));
  await click(row("Beta"));
  assert.deepEqual(selected, ["beta"]);
  assert.equal(button.getAttribute("aria-expanded"), "false");
});
