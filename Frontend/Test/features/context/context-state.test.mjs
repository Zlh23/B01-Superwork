import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { JSDOM } from 'jsdom';
import { useProjectWorkspace } from '../../../src/WorkspaceLayout/DocumentWorkbench/useProjectWorkspace.ts';

const projectPayload = name => ({
  project: { id: name, name, purposeMarkdown: '', startupInstructionsMarkdown: '', projectGraph: { domains: [] } },
  environments: [], rootErrors: [], rootWarnings: [],
});

async function mount(t, url = 'http://localhost/', initialProjects = [{ id: 'alpha', name: 'Alpha' }], strict = false) {
  const dom = new JSDOM('<div id="root"></div>', { url });
  const saved = { window: globalThis.window, document: globalThis.document, localStorage: globalThis.localStorage, fetch: globalThis.fetch, EventSource: globalThis.EventSource, act: globalThis.IS_REACT_ACT_ENVIRONMENT };
  globalThis.window = dom.window; globalThis.document = dom.window.document; globalThis.localStorage = dom.window.localStorage; globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const requests = [];
  const streams = [];
  globalThis.fetch = async (url, init) => {
    const target = new URL(String(url), 'http://localhost'); requests.push(target);
    if (target.pathname.startsWith('/api/rpc/')) {
      const procedure=target.pathname.slice('/api/rpc/'.length); const args=JSON.parse(init?.body||'{}').json||{};
      if(procedure==='project/read') return Response.json({json:projectPayload(args.name)});
      if(procedure==='projects/list') return Response.json({json:{projects:initialProjects,root:'/tmp'}});
      if(procedure==='events/subscribe') {
        const stream={controller:null,project:args.project||'',closed:false};
        return new Response(new ReadableStream({start(c){stream.controller=c;streams.push(stream);const e=new TextEncoder();c.enqueue(e.encode('data: '+JSON.stringify({json:{type:'ready',project:stream.project,revision:0,areas:[]}})+'\n\n'));c.enqueue(e.encode('data: '+JSON.stringify({json:{type:'snapshot',project:stream.project,revision:1,areas:['workspace','roadmap','tests']}})+'\n\n'));},cancel(){stream.closed=true;}}),{headers:{'content-type':'text/event-stream'}});
      }
      return Response.json({json:{}});
    }
    return Response.json(projectPayload('alpha'));
  };
  const sources = [];
  globalThis.EventSource = class {
    constructor(url) { this.url = url; this.listeners = new Map(); sources.push(this); }
    addEventListener(type, listener) { this.listeners.set(type, listener); }
    close() { this.closed = true; }
    emit(type, value) { this.listeners.get(type)?.({ data: JSON.stringify(value) }); }
  };
  let workspace;
  function Probe() { workspace = useProjectWorkspace(initialProjects); return null; }
  const root = createRoot(dom.window.document.getElementById('root'));
  await act(() => root.render(strict
    ? React.createElement(React.StrictMode, null, React.createElement(Probe))
    : React.createElement(Probe)));
  t.after(async () => { await act(() => root.unmount()); dom.window.close(); Object.assign(globalThis, saved); });
  return {
    dom, requests, sources, streams,
    emitEvent(project,event){const stream=[...streams].reverse().find(item=>item.project===project&&!item.closed);if(!stream)throw new Error(`No active stream for ${project}`);stream.controller.enqueue(new TextEncoder().encode("data: "+JSON.stringify({json:event})+"\n\n"));},
    closeStream(project){const stream=[...streams].reverse().find(item=>item.project===project&&!item.closed);if(!stream)throw new Error(`No active stream for ${project}`);stream.closed=true;stream.controller.close();},
    get workspace() { return workspace; },
  };
}

test('project URL selects and loads the matching complete snapshot', async t => {
  const harness = await mount(t, 'http://localhost/?project=alpha');
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  assert.equal(harness.workspace.selected, 'alpha');
  assert.equal(harness.workspace.project.project.name, 'alpha');
  assert.equal(harness.workspace.project.environments.length, 0);
  assert.equal(harness.workspace.loading, false);
  assert.equal(harness.workspace.liveStatus, 'connected');
  assert.ok(harness.requests.some(request => request.pathname === '/api/rpc/project/read'));
});

test('SSE ready is ignored and the initial snapshot does not trigger a duplicate project request', async t => {
  const harness = await mount(t, 'http://localhost/?project=alpha');
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  assert.equal(harness.requests.filter(request => request.pathname === '/api/rpc/project/read').length, 1);
  assert.ok(harness.requests.some(request => request.pathname === '/api/rpc/events/subscribe'));
  assert.equal(harness.workspace.liveStatus, 'connected');
});

test('Strict Mode effect replay still loads the project selected by the URL', async t => {
  const harness = await mount(t, 'http://localhost/?project=alpha', undefined, true);
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  assert.equal(harness.workspace.selected, 'alpha');
  assert.equal(harness.workspace.project?.project.name, 'alpha');
  assert.equal(harness.workspace.loading, false);
  assert.equal(harness.requests.filter(request => request.pathname === '/api/rpc/project/read').length, 2);
});

test('project selection invalidates a previous in-flight response and updates the URL', async t => {
  const harness = await mount(t);
  await act(async () => { await harness.workspace.requestProjectSnapshot('beta'); });
  assert.equal(harness.workspace.selected, 'beta');
  assert.equal(harness.workspace.project.project.name, 'beta');
  assert.equal(new URL(harness.dom.window.location.href).searchParams.get('project'), 'beta');
});

test('project changes over oRPC refresh the workspace snapshot', async t => {
  const harness = await mount(t, 'http://localhost/?project=alpha');
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  const before = harness.workspace.liveRevision;
  await act(async () => {
    harness.emitEvent('alpha', { type: 'change', project: 'alpha', revision: 2, areas: ['workspace'] });
    await new Promise(resolve => setTimeout(resolve, 160));
  });
  assert.equal(harness.workspace.liveRevision, before + 1);
  assert.equal(harness.requests.filter(request => request.pathname === '/api/rpc/project/read').length, 2);
});

test('a reconnect snapshot reloads current project data', async t => {
  const harness = await mount(t, 'http://localhost/?project=alpha');
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  harness.closeStream('alpha');
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 650)); });
  assert.ok(harness.streams.filter(stream => stream.project === 'alpha').length >= 2);
  assert.equal(harness.requests.filter(request => request.pathname === '/api/rpc/project/read').length, 2);
});

test('switching projects cancels a pending refresh from the previous project', async t => {
  const harness = await mount(t, 'http://localhost/?project=alpha', [
    { id: 'alpha', name: 'Alpha' },
    { id: 'beta', name: 'Beta' },
  ]);
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  const before = harness.workspace.liveRevision;
  await act(async () => {
    harness.emitEvent('alpha', { type: 'change', project: 'alpha', revision: 2, areas: ['workspace'] });
    await harness.workspace.requestProjectSnapshot('beta');
    await new Promise(resolve => setTimeout(resolve, 150));
  });
  assert.equal(harness.workspace.selected, 'beta');
  assert.equal(harness.workspace.project.project.name, 'beta');
  assert.equal(harness.workspace.liveRevision, before);
});
