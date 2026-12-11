// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  annotateProgressLines,
  ChatRow,
  isLiveFeedHidden,
  isPatrolVital,
  isSelfAside,
  parseDelegateChildLabel,
} from './OfficeChat.tsx';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const line = {
  id: 'a1',
  ts: 1,
  kind: 'aside',
  tags: ['aside', 'banter'],
  from: 'Coder',
  fromId: 'pool-coder',
  text: 'One more point. Focus.',
  face: '⌁',
  color: '#6EE7D8',
};

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('isSelfAside', () => {
  it('matches kind or the aside tag', () => {
    expect(isSelfAside({ kind: 'aside' })).toBe(true);
    expect(isSelfAside({ kind: 'say', tags: ['aside'] })).toBe(true);
    expect(isSelfAside({ kind: 'say', tags: ['banter'] })).toBe(false);
  });
});

describe('isLiveFeedHidden', () => {
  it('hides asides from the live company feed', () => {
    expect(isLiveFeedHidden({ kind: 'aside', tags: ['aside', 'banter'] })).toBe(true);
    expect(isLiveFeedHidden({ kind: 'say', tags: ['aside'] })).toBe(true);
  });

  it('keeps patrol vitals and ordinary channel lines', () => {
    expect(isLiveFeedHidden({ kind: 'task', tags: ['task', 'patrol'] })).toBe(false);
    expect(isLiveFeedHidden({ kind: 'say', tags: ['banter'] })).toBe(false);
    expect(isLiveFeedHidden({ kind: 'say', tags: ['task'] })).toBe(false);
  });
});

describe('isPatrolVital', () => {
  it('detects patrol-tagged rows', () => {
    expect(isPatrolVital({ tags: ['task', 'patrol'] })).toBe(true);
    expect(isPatrolVital({ tags: ['banter'] })).toBe(false);
  });
});

describe('ChatRow aside', () => {
  it('renders self-talk indented, muted, and labeled aside (Hist)', () => {
    act(() => {
      root.render(
        <ul>
          <ChatRow m={line} />
        </ul>,
      );
    });
    const row = container.querySelector('li');
    expect(row?.getAttribute('data-aside')).toBe('true');
    expect(row?.className).toContain('border-l');
    expect(row?.className).toContain('border-ink-700');
    expect(container.textContent).toContain('aside');
    expect(container.textContent).toContain('One more point. Focus.');
    const body = [...container.querySelectorAll('span')].find((el) => el.textContent === ' One more point. Focus.');
    expect(body?.className).toContain('italic');
    expect(body?.className).toContain('text-ink-400');
    expect(container.querySelector('button')).toBeNull();
  });

  it('leaves a normal channel line unlabeled', () => {
    act(() => {
      root.render(
        <ul>
          <ChatRow m={{ ...line, kind: 'say', tags: ['banter'], text: 'Board is quiet.' }} />
        </ul>,
      );
    });
    const row = container.querySelector('li');
    expect(row?.getAttribute('data-aside')).toBeNull();
    expect(row?.getAttribute('data-patrol')).toBeNull();
    expect(row?.className).not.toContain('border-l');
    expect(container.textContent).not.toContain('aside');
    expect(container.textContent).toContain('Board is quiet.');
  });

  it('styles patrol vitals distinctly from muted aside fluff', () => {
    act(() => {
      root.render(
        <ul>
          <ChatRow
            m={{
              ...line,
              kind: 'task',
              tags: ['task', 'patrol'],
              from: 'Chief of Staff',
              text: 'Patrol warn: Watcher flagged latency — assigned to Coder.',
            }}
          />
        </ul>,
      );
    });
    const row = container.querySelector('li');
    expect(row?.getAttribute('data-aside')).toBeNull();
    expect(row?.getAttribute('data-patrol')).toBe('true');
    expect(container.textContent).toContain('patrol');
    expect(container.textContent).not.toContain('aside');
    expect(row?.className).toContain('border-state-working');
    const body = [...container.querySelectorAll('span')].find((el) =>
      el.textContent?.includes('Patrol warn'),
    );
    expect(body?.className).toContain('text-ink-100');
  });
});

describe('annotateProgressLines', () => {
  it('parses delegate child labels', () => {
    expect(parseDelegateChildLabel('CoS → Coder(coder) task=fix bugs')).toBe('Coder');
    expect(parseDelegateChildLabel('Chief → Helper (sub-abc) task=notes')).toBe('Helper');
  });

  it('groups delegate.pool / child steps under the parent flat log', () => {
    const lines = annotateProgressLines([
      { ts: 1, event: 'loop.start', detail: 'depth=0 task=ship it' },
      { ts: 2, event: 'round.start', detail: 'round=1/8' },
      { ts: 3, event: 'delegate.pool', detail: 'CoS → Coder(coder) task=fix tests' },
      { ts: 4, event: 'loop.start', detail: 'depth=1 task=fix tests' },
      { ts: 5, event: 'tool.ok', detail: 'read_file: ok' },
      { ts: 6, event: 'tool.ok', detail: 'delegate_task: [Coder] done' },
      { ts: 7, event: 'round.start', detail: 'round=2/8' },
    ]);
    expect(lines.map((l) => l.role)).toEqual([
      'parent',
      'parent',
      'delegate',
      'child',
      'child',
      'delegate',
      'parent',
    ]);
    expect(lines[2]?.childLabel).toBe('Coder');
    expect(lines[4]?.childLabel).toBe('Coder');
    expect(lines[6]?.role).toBe('parent');
    expect(lines[lines.length - 1]?.active).toBe(true);
    expect(lines.slice(0, -1).every((l) => l.done)).toBe(true);
  });
});
