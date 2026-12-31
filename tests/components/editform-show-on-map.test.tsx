import { describe, it, expect, vi, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import EditForm from '../../src/components/EditForm';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const definitions = { categories: ['tools'], usageflags: ['Town'], valueflags: ['Tier1'], tags: ['tagA'] };

const type = (name: string) => ({
  name, category: 'tools', nominal: 1, min: 0, lifetime: 60, restock: 0,
  quantmin: -1, quantmax: -1, flags: {}, usage: [], value: [], tag: [],
});

const roots: { unmount: () => void }[] = [];
afterEach(() => {
  act(() => { roots.splice(0).forEach(r => r.unmount()); });
  document.body.innerHTML = '';
});

async function render(names: string[], onShowOnMap?: (classes: string[]) => void) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () => {
    root.render(
      <EditForm
        definitions={definitions}
        selectedTypes={names.map(type) as any}
        onCancel={() => {}}
        onSave={() => {}}
        selectedProfileId="p1"
        onShowOnMap={onShowOnMap}
      />,
    );
  });
  return container;
}

const button = (c: Element) => c.querySelector('[data-testid="show-in-live-map"]') as HTMLButtonElement | null;

describe('EditForm — Show in live map', () => {
  it('sits on the tab row and hands over the selected class', async () => {
    const onShow = vi.fn();
    const container = await render(['M4A1'], onShow);

    const btn = button(container)!;
    expect(btn.textContent).toContain('Show in live map');
    // Same row as the tabs: the tab buttons are its container's siblings.
    const row = btn.closest('div.ml-auto')!.parentElement!;
    expect([...row.querySelectorAll('button')].some(b => b.textContent?.trim() === 'Loot Economy')).toBe(true);

    await act(async () => { btn.click(); });
    expect(onShow).toHaveBeenCalledWith(['M4A1']);
  });

  it('takes two classes, and is disabled for more than the finder can search', async () => {
    const onShow = vi.fn();
    const two = await render(['M4A1', 'AKM'], onShow);
    await act(async () => { button(two)!.click(); });
    expect(onShow).toHaveBeenCalledWith(['M4A1', 'AKM']);

    const three = await render(['M4A1', 'AKM', 'TunaCan'], onShow);
    expect(button(three)!.disabled).toBe(true);
  });

  it('is absent when nothing can open the map', async () => {
    const container = await render(['M4A1']);
    expect(button(container)).toBeNull();
  });
});
