import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react';
import { HierarchicalTree } from '../../src/components/hierarchical/HierarchicalTree';
import { HierarchicalProperties } from '../../src/components/hierarchical/HierarchicalProperties';
import type { ChildListConfig } from '../../src/components/hierarchical/HierarchicalNodeItem';
import type { LoadoutNode } from '../../src/types/loadouts';

// @ts-expect-error - test-only global flag not in the ambient types
global.IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@/contexts/CatalogContext', () => ({
  useCatalog: () => ({ displayNameFor: () => '' }),
  useItemCapabilities: () => ({ acceptsAttachments: null, holdsCargo: null }),
  useAttachmentSlots: () => null,
}));

// What the Deer Isle carrier loot editor passes: attachments only.
const CHILD_LISTS: ChildListConfig[] = [{ key: 'attachments', label: 'Attachments', icon: () => null }];

const optic = (): LoadoutNode => ({
  id: 'optic',
  type: 'item',
  name: 'M68Optic',
  chance: 1,
  isExpanded: true,
  attachments: [{ id: 'battery', type: 'item', name: 'Battery9V', chance: 1, attachments: [], cargo: [] }],
  cargo: [],
});

async function mount(element: React.ReactElement) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => { root.render(element); });
  return { container, cleanup: () => { root.unmount(); document.body.removeChild(container); } };
}

const renderTree = (itemsOnly: boolean, onUpdate: (items: LoadoutNode[]) => void = () => {}) =>
  mount(
    <HierarchicalTree
      items={[optic()]}
      childLists={CHILD_LISTS}
      itemsOnly={itemsOnly}
      onUpdate={onUpdate}
      onSelect={() => {}}
      onAddTemplate={() => {}}
      selectedNodeId={null}
    />,
  );

const renderProperties = (itemsOnly: boolean) =>
  mount(
    <HierarchicalProperties
      node={optic()}
      onUpdate={() => {}}
      onClose={() => {}}
      typeOptions={['M68Optic']}
      availableTemplates={[]}
      config={{ title: 'Attachment', showQuantity: false, showDamage: false, itemsOnly }}
    />,
  );

const buttons = (container: HTMLElement) => Array.from(container.querySelectorAll('button'));
const hasButton = (container: HTMLElement, text: string) => buttons(container).some((b) => b.textContent?.trim() === text);

describe('itemsOnly', () => {
  it('leaves the tree as it was when not asked for', async () => {
    const { container, cleanup } = await renderTree(false);
    expect(hasButton(container, 'Group')).toBe(true);
    expect(hasButton(container, 'Template')).toBe(true);
    expect(hasButton(container, 'Add')).toBe(true);
    cleanup();
  });

  it('hides Group and Template in the tree but keeps Add', async () => {
    const { container, cleanup } = await renderTree(true);
    expect(hasButton(container, 'Group')).toBe(false);
    expect(hasButton(container, 'Template')).toBe(false);
    expect(hasButton(container, 'Add')).toBe(true);
    cleanup();
  });

  // A linked clone is a loadout-library concept; a format with no such thing must get a real copy.
  it('duplicates a child as an independent copy, not a linked clone', async () => {
    const onUpdate = vi.fn();
    const { container, cleanup } = await renderTree(true, onUpdate);
    const duplicate = container.querySelector<HTMLButtonElement>('button[aria-label="Duplicate item"]')!;
    expect(duplicate.title).toBe('Duplicate');
    await act(async () => { duplicate.click(); });

    const children = (onUpdate.mock.calls.at(-1)![0] as LoadoutNode[])[0].attachments;
    expect(children.map((c) => c.name)).toEqual(['Battery9V', 'Battery9V']);
    expect(children[1].linkedTo).toBeUndefined();
    expect(children[1].id).not.toBe(children[0].id);
    cleanup();
  });

  it('still duplicates as a linked clone by default', async () => {
    const onUpdate = vi.fn();
    const { container, cleanup } = await renderTree(false, onUpdate);
    await act(async () => { container.querySelector<HTMLButtonElement>('button[aria-label="Duplicate item"]')!.click(); });
    const children = (onUpdate.mock.calls.at(-1)![0] as LoadoutNode[])[0].attachments;
    expect(children[1].linkedTo).toBe('battery');
    cleanup();
  });

  it('hides the Item / Group / Template switch in the properties drawer', async () => {
    const plain = await renderProperties(false);
    expect(plain.container.textContent).toContain('Node Type');
    plain.cleanup();

    const only = await renderProperties(true);
    expect(only.container.textContent).not.toContain('Node Type');
    expect(hasButton(only.container, 'Template')).toBe(false);
    // The class box and the chance are still there.
    expect(only.container.querySelector('[aria-label="Item Classname"]')).not.toBeNull();
    expect(only.container.textContent).toContain('Spawn Chance');
    only.cleanup();
  });
});
