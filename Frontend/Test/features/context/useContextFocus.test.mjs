import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { JSDOM } from 'jsdom';
import { useFocusPresentation } from '../../../src/WorkspaceLayout/FocusNavigation/navigation/useFocusPresentation.ts';

test('Function focus dims other Function cards within the focused domain', async t => {
  const dom = new JSDOM('<div id="mount"></div>', { url: 'http://localhost/' });
  const saved = {
    window: globalThis.window,
    document: globalThis.document,
    MutationObserver: globalThis.MutationObserver,
    act: globalThis.IS_REACT_ACT_ENVIRONMENT,
  };
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.MutationObserver = dom.window.MutationObserver;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;

  const mount = dom.window.document.getElementById('mount');
  const root = createRoot(mount);
  function Probe() {
    const ref = useRef(null);
    useFocusPresentation(ref, { envName: 'UI ENV', domain: 'API', function: 'function-b' });
    return React.createElement('section', { ref },
      React.createElement('div', { 'data-env': 'UI ENV', 'data-domain': 'API' },
        React.createElement('button', { 'data-function': 'function-a' }),
        React.createElement('button', { 'data-function': 'function-b' })),
      React.createElement('div', { 'data-env': 'Backend ENV', 'data-domain': 'API' },
        React.createElement('button', { 'data-function': 'function-b' })),
    );
  }

  t.after(async () => {
    await act(() => root.unmount());
    dom.window.close();
    globalThis.window = saved.window;
    globalThis.document = saved.document;
    globalThis.MutationObserver = saved.MutationObserver;
    globalThis.IS_REACT_ACT_ENVIRONMENT = saved.act;
  });

  await act(() => root.render(React.createElement(Probe)));
  const functions = mount.querySelectorAll('[data-function]');
  assert.equal(functions[0].getAttribute('data-focus-muted'), '1');
  assert.equal(functions[1].hasAttribute('data-focus-muted'), false);
  assert.equal(functions[2].getAttribute('data-focus-muted'), '1');
});
