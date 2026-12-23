// @vitest-environment jsdom
import { ApiError } from '@corral/client';
import { BUILTIN_SKILLS } from '@corral/core';
import { Gauge } from '@corral/react/icons';
import { act, createRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { expect, it, vi } from 'vitest';
import messages from '../../../../packages/react/src/messages/en.json' with { type: 'json' };
import type { AppCommand } from '../commandRegistry.ts';
import { ComposerInput } from './ComposerInput.tsx';

it('closes reference suggestions when focus leaves the request for a reference chip', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers();
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const input = createRef<HTMLTextAreaElement>();
  try {
    await act(async () =>
      root.render(
        <IntlProvider locale="en" messages={messages}>
          <ComposerInput
            value="@README.md"
            onChange={() => {}}
            onKeyDown={() => {}}
            sendKey="enter"
            onSend={() => {}}
            commands={[]}
            searchMentions={async () => ({ items: [], unread: [] })}
            onMention={(item) => item}
            inputRef={input}
            placeholder="Request"
            label="Request"
          />
          <button type="button">Remove reference</button>
        </IntlProvider>,
      ),
    );
    await act(async () => {
      input.current?.focus();
      input.current?.setSelectionRange(10, 10);
      input.current?.dispatchEvent(new KeyboardEvent('keyup', { key: 'd', bubbles: true }));
    });
    await act(async () => vi.advanceTimersByTimeAsync(80));
    expect(input.current?.getAttribute('role')).toBeNull();
    expect(input.current?.hasAttribute('aria-expanded')).toBe(false);
    expect(input.current?.getAttribute('aria-autocomplete')).toBe('list');
    expect(input.current?.getAttribute('aria-haspopup')).toBe('listbox');
    const list = document.getElementById(input.current?.getAttribute('aria-controls') ?? '');
    expect(list?.getAttribute('role')).toBe('listbox');
    expect(input.current?.hasAttribute('aria-activedescendant')).toBe(false);
    await act(async () => container.querySelector('button')?.focus());
    expect(input.current?.hasAttribute('aria-controls')).toBe(false);
    expect(input.current?.hasAttribute('aria-activedescendant')).toBe(false);
    expect(document.querySelector('[role="listbox"]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

// features/file-search.md: a lookup `@` could not read is said in the list's last line, which is
// chosen like any other line and reads again with the same words.
async function references(
  searchMentions: (query: string) => Promise<{
    items: { id: string; kind: 'run'; label: string; reference: { kind: 'run'; runId: string } }[];
    unread: ('files' | 'results')[];
  }>,
) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers();
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const input = createRef<HTMLTextAreaElement>();
  const onChange = vi.fn();
  await act(async () =>
    root.render(
      <IntlProvider locale="en" messages={messages}>
        <ComposerInput
          value="@re"
          onChange={onChange}
          onKeyDown={() => {}}
          sendKey="enter"
          onSend={() => {}}
          commands={[]}
          searchMentions={searchMentions}
          onMention={(item) => item}
          inputRef={input}
          placeholder="Request"
          label="Request"
        />
      </IntlProvider>,
    ),
  );
  await act(async () => {
    input.current?.focus();
    input.current?.setSelectionRange(3, 3);
    input.current?.dispatchEvent(new KeyboardEvent('keyup', { key: 'e', bubbles: true }));
  });
  await act(async () => vi.advanceTimersByTimeAsync(80));
  const key = (name: string) =>
    act(async () => {
      input.current?.dispatchEvent(
        new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }),
      );
      await vi.advanceTimersByTimeAsync(80);
    });
  const options = () =>
    [...document.querySelectorAll('[role="listbox"] [role="option"]')].map((option) =>
      option.textContent?.replace(/\s+/g, ' ').trim(),
    );
  const chosen = () =>
    document
      .getElementById(input.current?.getAttribute('aria-activedescendant') ?? '')
      ?.textContent?.replace(/\s+/g, ' ')
      .trim();
  return {
    input,
    onChange,
    key,
    options,
    chosen,
    list: () => document.querySelector('[role="listbox"]')?.textContent ?? '',
    close: async () => {
      await act(async () => root.unmount());
      container.remove();
      vi.useRealTimers();
      vi.unstubAllGlobals();
    },
  };
}

it('says what `@` could not read instead of “no match”, and its line reads again with the same words', async () => {
  const search = vi
    .fn<Parameters<typeof references>[0]>()
    .mockResolvedValueOnce({ items: [], unread: ['files', 'results'] })
    .mockResolvedValue({ items: [], unread: [] });
  const menu = await references(search);
  try {
    expect(menu.list()).not.toContain(messages.Composer.noReference);
    expect(menu.options()).toEqual(['Could not read files and folders and results. Try again']);
    expect(menu.chosen()).toBe('Could not read files and folders and results. Try again');

    await menu.key('Enter');

    expect(search).toHaveBeenCalledTimes(2);
    expect(search).toHaveBeenLastCalledWith('re');
    // Reading again is not choosing a reference: the request's words are as they were.
    expect(menu.onChange).not.toHaveBeenCalled();
    expect(menu.options()).toEqual([]);
    expect(menu.list()).toContain(messages.Composer.noReference);
  } finally {
    await menu.close();
  }
});

it('keeps what `@` did read and puts the unread line last, reached by the arrow keys', async () => {
  const run = {
    id: 'run:1',
    kind: 'run' as const,
    label: 'Run #1',
    reference: { kind: 'run' as const, runId: '1' },
  };
  const search = vi.fn(async () => ({ items: [run], unread: ['results' as const] }));
  const menu = await references(search);
  try {
    expect(menu.options()).toEqual(['Run #1', 'Could not read results. Try again']);
    expect(menu.chosen()).toBe('Run #1');
    await menu.key('ArrowUp');
    expect(menu.chosen()).toBe('Could not read results. Try again');
  } finally {
    await menu.close();
  }
});

async function keyed(sendKey: 'enter' | 'mod-enter') {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const input = createRef<HTMLTextAreaElement>();
  const onSend = vi.fn();
  const onKeyDown = vi.fn();
  await act(async () =>
    root.render(
      <IntlProvider locale="en" messages={messages}>
        <ComposerInput
          value="Run the tests too"
          onChange={() => {}}
          onKeyDown={onKeyDown}
          sendKey={sendKey}
          onSend={onSend}
          commands={[]}
          searchMentions={async () => ({ items: [], unread: [] })}
          onMention={(item) => item}
          inputRef={input}
          placeholder="Request"
          label="Request"
        />
      </IntlProvider>,
    ),
  );
  const press = async (init: KeyboardEventInit & { keyCode?: number }) => {
    const { keyCode, ...rest } = init;
    const event = new KeyboardEvent('keydown', {
      key: 'Enter',
      bubbles: true,
      cancelable: true,
      ...rest,
    });
    if (keyCode !== undefined) Object.defineProperty(event, 'keyCode', { value: keyCode });
    await act(async () => {
      input.current?.dispatchEvent(event);
    });
    return event;
  };
  const dispose = async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  };
  return { input, onSend, onKeyDown, press, dispose };
}

it.each([
  ['enter', {}, 'send'],
  ['enter', { ctrlKey: true }, 'send'],
  ['enter', { metaKey: true }, 'send'],
  ['enter', { altKey: true }, 'queue'],
  ['mod-enter', { ctrlKey: true }, 'send'],
  ['mod-enter', { metaKey: true }, 'send'],
  ['mod-enter', { ctrlKey: true, shiftKey: true }, 'send'],
  ['mod-enter', { altKey: true }, 'queue'],
] as const)('with the %s send key, Enter %o is %s', async (sendKey, modifiers, role) => {
  const view = await keyed(sendKey);
  try {
    const event = await view.press(modifiers);
    expect(view.onSend).toHaveBeenCalledTimes(1);
    expect(view.onSend).toHaveBeenCalledWith(role);
    expect(event.defaultPrevented).toBe(true);
  } finally {
    await view.dispose();
  }
});

it.each([
  ['enter', { altKey: true, shiftKey: true }],
  ['mod-enter', { altKey: true, shiftKey: true }],
  ['enter', { shiftKey: true }],
  ['mod-enter', {}],
  ['mod-enter', { shiftKey: true }],
] as const)('with the %s send key, Enter %o keeps the line break', async (sendKey, modifiers) => {
  const view = await keyed(sendKey);
  try {
    const event = await view.press(modifiers);
    expect(view.onSend).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
  } finally {
    await view.dispose();
  }
});

// workbench.md: a `/` command that takes a value is written after its name and run by the send
// key; picking it from the menu leaves the name and a space for the value.
async function withCommands(sendKey: 'enter' | 'mod-enter', initial: string) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    callback(0);
    return 0;
  });
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const input = createRef<HTMLTextAreaElement>();
  const onSend = vi.fn();
  const takes = vi.fn();
  const compact = vi.fn();
  const commands: AppCommand[] = [
    {
      id: 'auto',
      title: 'Set the context window',
      group: 'Request',
      slash: 'autocompaction',
      icon: Gauge,
      takesValue: true,
      run: takes,
    },
    { id: 'compact', title: 'Compact', group: 'Run', slash: 'compact', run: compact },
    {
      id: 'paused',
      title: 'Pause',
      group: 'Run',
      slash: 'pause',
      disabled: true,
      hint: 'No active run',
      run: takes,
    },
  ];
  let text = initial;
  function Harness() {
    const [value, setValue] = useState(initial);
    text = value;
    return (
      <IntlProvider locale="en" messages={messages}>
        <ComposerInput
          value={value}
          onChange={setValue}
          onKeyDown={() => {}}
          sendKey={sendKey}
          onSend={onSend}
          commands={commands}
          searchMentions={async () => ({ items: [], unread: [] })}
          onMention={(item) => item}
          inputRef={input}
          placeholder="Request"
          label="Request"
        />
      </IntlProvider>
    );
  }
  await act(async () => root.render(<Harness />));
  await act(async () => {
    input.current?.focus();
    input.current?.setSelectionRange(initial.length, initial.length);
    input.current?.dispatchEvent(new KeyboardEvent('keyup', { key: 'End', bubbles: true }));
  });
  const press = async (init: KeyboardEventInit = {}) => {
    await act(async () => {
      input.current?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...init }),
      );
    });
  };
  const dispose = async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  };
  return { input, onSend, takes, compact, press, dispose, text: () => text };
}

it.each(['Enter', 'Tab'])(
  'keeps an exact unavailable command on %s instead of selecting an unrelated row',
  async (key) => {
    const view = await withCommands('enter', '/pause');
    try {
      await view.press({ key });
      expect(view.text()).toBe('/pause');
      expect(view.onSend).not.toHaveBeenCalled();
      expect(view.takes).not.toHaveBeenCalled();
      expect(view.compact).not.toHaveBeenCalled();
      const active = document.getElementById(
        view.input.current?.getAttribute('aria-activedescendant') ?? '',
      );
      expect(active?.getAttribute('aria-disabled')).toBe('true');
      expect(active?.textContent).toContain('/pause');
      expect(active?.textContent).toContain('No active run');
    } finally {
      await view.dispose();
    }
  },
);

it('keeps the draft on press and executes a completed primary click once', async () => {
  const view = await withCommands('enter', '/comp');
  try {
    const option = document.querySelector<HTMLElement>('[role="option"]')!;
    for (const button of [2, 1, 0]) {
      await act(async () => {
        option.dispatchEvent(
          new MouseEvent('mousedown', { button, bubbles: true, cancelable: true }),
        );
      });
      expect(view.text()).toBe('/comp');
      expect(view.compact).not.toHaveBeenCalled();
    }
    await act(async () => option.click());
    expect(view.text()).toBe('');
    expect(view.compact).toHaveBeenCalledTimes(1);
  } finally {
    await view.dispose();
  }
});

it('leads each `/` row with its command’s own icon, and a command without one with the command mark, never `/`', async () => {
  const view = await withCommands('enter', '/');
  try {
    const rows = [...document.querySelectorAll<HTMLElement>('[role="option"]')];
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining('/autocompaction'),
      expect.stringContaining('/compact'),
    ]);
    const marks = rows.map((row) => row.querySelector('svg')?.getAttribute('class') ?? '');
    expect(marks[0]).toContain('lucide-gauge');
    expect(marks[1]).toContain('lucide-command');
    expect(document.querySelector('[role="listbox"] .lucide-slash')).toBeNull();
  } finally {
    await view.dispose();
  }
});

it('keeps a new text selection made immediately after accepting a suggestion', async () => {
  const view = await withCommands('enter', '/autoc');
  const frames: FrameRequestCallback[] = [];
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback));
  try {
    await view.press();
    const box = view.input.current;
    if (!box) throw new Error('The request box was unmounted.');
    expect(box.value).toBe('/autocompaction ');
    box.select();
    await act(async () => {
      for (const frame of frames.splice(0)) frame(16);
    });
    expect(box.selectionStart).toBe(0);
    expect(box.selectionEnd).toBe(box.value.length);
  } finally {
    await view.dispose();
  }
});

it('picking a command that takes a value leaves its name and a space, and runs nothing yet', async () => {
  const view = await withCommands('enter', '/autoc');
  try {
    const list = document.getElementById(view.input.current?.getAttribute('aria-controls') ?? '');
    const option = document.getElementById(
      view.input.current?.getAttribute('aria-activedescendant') ?? '',
    );
    expect(list?.getAttribute('role')).toBe('listbox');
    expect(option?.getAttribute('aria-selected')).toBe('true');
    expect(list?.contains(option)).toBe(true);
    await view.press();
    expect(view.input.current?.hasAttribute('aria-controls')).toBe(false);
    expect(view.input.current?.hasAttribute('aria-activedescendant')).toBe(false);
    expect(view.text()).toBe('/autocompaction ');
    expect(view.takes).not.toHaveBeenCalled();
    expect(view.onSend).not.toHaveBeenCalled();
    // The menu is closed now: the send key goes to the composer, which runs the command.
    await view.press();
    expect(view.onSend).toHaveBeenCalledWith('send');
  } finally {
    await view.dispose();
  }
});

it.each([
  ['enter', {}],
  ['mod-enter', { ctrlKey: true }],
] as const)(
  'with the %s send key, the send key on a value command’s whole name sends it to the composer',
  async (sendKey, modifiers) => {
    const view = await withCommands(sendKey, '/autocompaction');
    try {
      const list = document.getElementById(view.input.current?.getAttribute('aria-controls') ?? '');
      const option = document.getElementById(
        view.input.current?.getAttribute('aria-activedescendant') ?? '',
      );
      expect(list?.getAttribute('role')).toBe('listbox');
      expect(option?.getAttribute('aria-selected')).toBe('true');
      expect(list?.contains(option)).toBe(true);
      await view.press(modifiers);
      expect(view.onSend).toHaveBeenCalledWith('send');
      expect(view.text()).toBe('/autocompaction');
    } finally {
      await view.dispose();
    }
  },
);

it('Enter in the menu still completes a value command when Enter is not the send key, and runs a command without a value at once', async () => {
  const typed = await withCommands('mod-enter', '/autocompaction');
  try {
    await typed.press();
    expect(typed.text()).toBe('/autocompaction ');
    expect(typed.onSend).not.toHaveBeenCalled();
  } finally {
    await typed.dispose();
  }
  const plain = await withCommands('enter', '/compact');
  try {
    await plain.press();
    expect(plain.compact).toHaveBeenCalledTimes(1);
    expect(plain.text()).toBe('');
    expect(plain.onSend).not.toHaveBeenCalled();
  } finally {
    await plain.dispose();
  }
});

it.each(['enter', 'mod-enter'] as const)(
  'never sends during an IME composition, whatever the key (%s send key)',
  async (sendKey) => {
    const view = await keyed(sendKey);
    try {
      const keys = [
        {},
        { ctrlKey: true },
        { metaKey: true },
        { altKey: true },
        { ctrlKey: true, shiftKey: true },
      ];
      // The browser says the key belongs to the composition.
      for (const modifiers of keys) await view.press({ ...modifiers, isComposing: true });
      // Older engines say it only through keyCode 229.
      for (const modifiers of keys) await view.press({ ...modifiers, keyCode: 229 });
      // Between compositionstart and compositionend, a key that does not say so itself.
      await act(async () => {
        view.input.current?.dispatchEvent(
          new CompositionEvent('compositionstart', { bubbles: true }),
        );
      });
      for (const modifiers of keys) await view.press(modifiers);
      expect(view.onSend).not.toHaveBeenCalled();
      await act(async () => {
        view.input.current?.dispatchEvent(
          new CompositionEvent('compositionend', { bubbles: true }),
        );
      });
      await view.press(sendKey === 'enter' ? {} : { ctrlKey: true });
      expect(view.onSend).toHaveBeenCalledTimes(1);
    } finally {
      await view.dispose();
    }
  },
);

it('offers `#N` as one pull request pin without reading anything, and choosing it pins once', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers();
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const input = createRef<HTMLTextAreaElement>();
  const onChange = vi.fn();
  const onPin = vi.fn();
  const searchMentions = vi.fn(async () => ({ items: [], unread: [] }));
  const render = (pin?: typeof onPin) =>
    root.render(
      <IntlProvider locale="en" messages={messages}>
        <ComposerInput
          value="see #12"
          onChange={onChange}
          onKeyDown={() => {}}
          sendKey="enter"
          onSend={() => {}}
          commands={[]}
          searchMentions={searchMentions}
          onMention={(item) => item}
          {...(pin ? { onPin: pin } : {})}
          inputRef={input}
          placeholder="Request"
          label="Request"
        />
      </IntlProvider>,
    );
  const open = async () => {
    await act(async () => {
      input.current?.focus();
      input.current?.setSelectionRange(7, 7);
      input.current?.dispatchEvent(new KeyboardEvent('keyup', { key: '2', bubbles: true }));
    });
    await act(async () => vi.advanceTimersByTimeAsync(80));
  };
  try {
    await act(async () => render());
    await open();
    expect(document.querySelector('[role="listbox"]')).toBeNull();
    await act(async () => render(onPin));
    await open();
    const options = [...document.querySelectorAll('[role="listbox"] [role="option"]')];
    expect(options.map((option) => option.textContent?.replace(/\s+/g, ' ').trim())).toEqual([
      `#12${messages.Composer.pinDetail.github_number}`,
    ]);
    expect(
      document.querySelector('[role="listbox"] [role="group"]')?.getAttribute('aria-label'),
    ).toBe(messages.Composer.group.github_number);
    expect(searchMentions).not.toHaveBeenCalled();
    await act(async () => {
      input.current?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
      );
      await vi.advanceTimersByTimeAsync(80);
    });
    expect(onPin).toHaveBeenCalledTimes(1);
    expect(onPin.mock.calls[0]?.[0]).toMatchObject({
      token: '#12',
      request: { kind: 'github_number', number: 12 },
    });
    expect(onChange).toHaveBeenLastCalledWith('see #12 ');
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it('keeps `#` as plain text in a conversation whose work folder is not on GitHub, after the first answer says so', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers();
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const input = createRef<HTMLTextAreaElement>();
  const github = vi.fn(async () => {
    throw new ApiError(403, 'CAPABILITY_DENIED', 'not a GitHub repository', {
      reason: 'not_github',
    });
  });
  const open = async () => {
    await act(async () => {
      input.current?.focus();
      input.current?.setSelectionRange(9, 9);
      input.current?.dispatchEvent(new KeyboardEvent('keyup', { key: 'o', bubbles: true }));
    });
    await act(async () => vi.advanceTimersByTimeAsync(80));
  };
  try {
    await act(async () =>
      root.render(
        <IntlProvider locale="en" messages={messages}>
          <ComposerInput
            value="see #todo"
            onChange={() => {}}
            onKeyDown={() => {}}
            sendKey="enter"
            onSend={() => {}}
            commands={[]}
            searchMentions={async () => ({ items: [], unread: [] })}
            onMention={(item) => item}
            onPin={() => {}}
            sources={{ github }}
            inputRef={input}
            placeholder="Request"
            label="Request"
          />
        </IntlProvider>,
      ),
    );
    await open();
    expect(github).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[role="listbox"]')).toBeNull();
    await open();
    expect(github).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[role="listbox"]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it('shows each skill in the slash list with its description, a built-in one in the screen language', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers();
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const input = createRef<HTMLTextAreaElement>();
  const review = BUILTIN_SKILLS.find((skill) => skill.name === 'corral-review');
  expect(review).toBeTruthy();
  const skills = vi.fn(async () => [
    { name: 'notes', resourceHash: 'a'.repeat(64), entry: 'SKILL.md', description: 'Keeps notes' },
    {
      name: 'corral-review',
      resourceHash: review?.resourceHash ?? '',
      entry: review?.entry ?? '',
      description: 'untranslated',
    },
  ]);
  try {
    await act(async () =>
      root.render(
        <IntlProvider locale="en" messages={messages}>
          <ComposerInput
            value="/"
            onChange={() => {}}
            onKeyDown={() => {}}
            sendKey="enter"
            onSend={() => {}}
            commands={[]}
            searchMentions={async () => ({ items: [], unread: [] })}
            onMention={(item) => item}
            onSkill={() => {}}
            sources={{ github: async () => [], skills }}
            inputRef={input}
            placeholder="Request"
            label="Request"
          />
        </IntlProvider>,
      ),
    );
    await act(async () => {
      input.current?.focus();
      input.current?.setSelectionRange(1, 1);
      input.current?.dispatchEvent(new KeyboardEvent('keyup', { key: '/', bubbles: true }));
    });
    await act(async () => vi.advanceTimersByTimeAsync(80));
    const rows = [...document.querySelectorAll('[role="listbox"] [role="option"]')].map((row) =>
      row.textContent?.replace(/\s+/g, ' ').trim(),
    );
    expect(rows).toContain('notesKeeps notes');
    expect(rows).toContain(`corral-review${messages.BuiltinSkills['corral-review']}`);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
