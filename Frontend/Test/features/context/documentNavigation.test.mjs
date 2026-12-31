import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveDocumentNavigation } from '../../../src/WorkspaceLayout/FocusNavigation/navigation/focusModel.ts';

const environments = [
  { name: 'Core', domains: [
    { name: 'ProjectExplorer', components: [{ functions: [{ id: 'read-project' }] }] },
    { name: 'WorkspaceLayout', components: [{ functions: [{ id: 'set-focus' }] }] },
  ] },
  { name: 'Agent', domains: [
    { name: 'MainAgent', components: [] },
    { name: 'ProjectAgent', components: [] },
  ] },
];

test('document navigation projects the current Environment, Domain, and valid Function', () => {
  assert.deepEqual(resolveDocumentNavigation(environments, { envName: 'Core', domain: 'WorkspaceLayout', function: 'set-focus', rev: 3 }), {
    activeName: 'Core', sectionId: 'WorkspaceLayout', functionId: 'set-focus',
  });
});

test('missing children fall back to the first valid location without retaining stale Function IDs', () => {
  assert.deepEqual(resolveDocumentNavigation(environments, { envName: 'Core', domain: 'Removed', function: 'old', rev: 1 }), {
    activeName: 'Core', sectionId: 'ProjectExplorer', functionId: '',
  });
  assert.deepEqual(resolveDocumentNavigation([], null), { activeName: '', sectionId: '', functionId: '' });
});
