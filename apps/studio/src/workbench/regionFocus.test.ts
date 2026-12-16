// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cycleRegion, focusRegion, regionOf } from './regionFocus.ts';

const seen = (element: Element) => !element.closest('[hidden], [inert]');

function screen(html: string) {
  document.body.innerHTML = html;
  return (selector: string) => document.querySelector<HTMLElement>(selector) as HTMLElement;
}

const SESSION = `
  <nav data-focus-region="sidebar">
    <button>New conversation</button>
    <ul>
      <li data-session-row="s1">
        <a href="#s1" tabindex="-1">One</a><button tabindex="0">Actions for One</button>
      </li>
      <li data-session-row="s2"><a href="#s2" tabindex="0" id="row">Two</a></li>
    </ul>
  </nav>
  <div data-focus-region="page">
    <section data-focus-region="conversation" tabindex="0">
      <ol>
        <li data-chat-item="a"><button id="older">Copy</button></li>
        <li data-chat-item="b" data-latest id="latest">Answer</li>
      </ol>
    </section>
    <div data-focus-region="composer"><textarea data-composer-input id="input"></textarea></div>
    <section data-slot="side-panel-side" id="panel">
      <div role="separator" tabindex="0" id="grip"></div>
      <div role="tablist">
        <button role="tab" aria-selected="false">Files</button>
        <button role="tab" aria-selected="true" id="tab">Run #1</button>
      </div>
    </section>
    <section data-slot="side-panel-bottom" id="dock" hidden>
      <div role="tablist"><button role="tab" aria-selected="true" id="terminal">Terminal 1</button></div>
    </section>
  </div>`;

const focused = () => document.activeElement?.id;

afterEach(() => {
  document.body.innerHTML = '';
});

describe('F6 moves the focus between the regions on screen', () => {
  it('goes round the regions in screen order, each at its one meaningful place, and back with Shift', () => {
    const $ = screen(SESSION);
    $('#input').focus();
    expect(cycleRegion(1, seen)).toBe(true);
    expect(focused()).toBe('tab');
    expect(cycleRegion(1, seen)).toBe(true);
    expect(focused()).toBe('row');
    expect(cycleRegion(1, seen)).toBe(true);
    expect(focused()).toBe('latest');
    expect(cycleRegion(1, seen)).toBe(true);
    expect(focused()).toBe('input');
    expect(cycleRegion(-1, seen)).toBe(true);
    expect(focused()).toBe('latest');
    expect(cycleRegion(-1, seen)).toBe(true);
    expect(focused()).toBe('row');
    expect(cycleRegion(-1, seen)).toBe(true);
    expect(focused()).toBe('tab');
  });

  it('never lands on a resize grip: the panel is reached at its selected tab', () => {
    const $ = screen(SESSION);
    $('#input').focus();
    cycleRegion(1, seen);
    expect(document.activeElement).not.toBe($('#grip'));
    expect(document.activeElement?.getAttribute('role')).toBe('tab');
  });

  it('reaches a panel with no tab at its first control, still not the grip', () => {
    const $ = screen(SESSION);
    $('#panel').innerHTML =
      '<div role="separator" tabindex="0" id="grip"></div><button id="runs">Runs</button>';
    $('#input').focus();
    cycleRegion(1, seen);
    expect(focused()).toBe('runs');
  });

  it('comes back to the place last focused in the conversation', () => {
    const $ = screen(SESSION);
    $('#older').focus();
    $('#input').focus();
    cycleRegion(-1, seen);
    expect(focused()).toBe('older');
  });

  it('lands on a waiting request before any turn, and on the control last used inside it', () => {
    const $ = screen(SESSION);
    $('ol').insertAdjacentHTML(
      'afterend',
      '<section data-pending-tray tabindex="-1" id="tray"><button id="approve">Approve</button></section>',
    );
    $('#older').focus();
    $('#input').focus();
    cycleRegion(-1, seen);
    expect(focused()).toBe('tray');
    $('#approve').focus();
    $('#input').focus();
    cycleRegion(-1, seen);
    expect(focused()).toBe('approve');
  });

  it('skips a region that is not on screen, and reaches the dock once it is shown', () => {
    const $ = screen(SESSION);
    $('nav').hidden = true;
    $('#panel').hidden = true;
    $('#input').focus();
    cycleRegion(1, seen);
    expect(focused()).toBe('latest');
    $('#dock').hidden = false;
    $('#input').focus();
    cycleRegion(1, seen);
    expect(focused()).toBe('terminal');
  });

  it('skips a conversation with no turn, and does nothing when no other region is there', () => {
    const $ = screen(SESSION);
    for (const turn of document.querySelectorAll('[data-chat-item]')) turn.remove();
    $('#panel').hidden = true;
    $('#input').focus();
    cycleRegion(1, seen);
    expect(focused()).toBe('row');
    $('nav').hidden = true;
    $('#input').focus();
    expect(cycleRegion(1, seen)).toBe(false);
    expect(focused()).toBe('input');
  });

  it('leaves the focus inside an open dialog, menu or list', () => {
    for (const layer of ['dialog', 'alertdialog', 'menu', 'listbox']) {
      const $ = screen(`${SESSION}<div role="${layer}"><button id="inside">Item</button></div>`);
      $('#inside').focus();
      expect(cycleRegion(1, seen)).toBe(false);
      expect(focused()).toBe('inside');
    }
  });

  it('on a screen with no conversation, moves between the sidebar and the page’s first control', () => {
    const $ = screen(`
      <nav data-focus-region="sidebar"><a href="#settings" id="nav">Settings</a></nav>
      <div data-focus-region="page"><main><h1>Settings</h1><button id="first">Save</button></main></div>`);
    $('#nav').focus();
    cycleRegion(1, seen);
    expect(focused()).toBe('first');
    cycleRegion(1, seen);
    expect(focused()).toBe('nav');
  });

  it('cycles between the main control and the selected rail link, falling back to the first link', () => {
    const $ = screen(`
      <nav data-focus-region="sidebar"><a id="projects" href="/projects">All projects</a>
        <a id="inbox" href="/inbox" aria-current="page">Needs you</a></nav>
      <div data-focus-region="page"><header><button>Search</button></header>
        <main><button id="filter">Filter</button></main></div>`);
    $('#filter').focus();
    cycleRegion(1, seen);
    expect(focused()).toBe('inbox');
    cycleRegion(-1, seen);
    expect(focused()).toBe('filter');
    $('#inbox').removeAttribute('aria-current');
    cycleRegion(1, seen);
    expect(focused()).toBe('projects');
  });

  it('from nowhere, forward starts at the first region and backward at the last', () => {
    screen(SESSION);
    cycleRegion(1, seen);
    expect(focused()).toBe('row');
    (document.activeElement as HTMLElement).blur();
    cycleRegion(-1, seen);
    expect(focused()).toBe('tab');
  });

  it('names the region an element is in, and focuses a region by name', () => {
    const $ = screen(SESSION);
    expect(regionOf($('#tab'))).toBe('panel');
    expect(regionOf(document.body)).toBeNull();
    expect(focusRegion('composer', seen)).toBe(true);
    expect(focused()).toBe('input');
    expect(focusRegion('dock', seen)).toBe(false);
  });
});

it('keeps F6 inside an open native dialog and ignores it once closed', () => {
  const $ = screen(SESSION + '<dialog open><button id="confirm">Confirm</button></dialog>');
  $('#confirm').focus();
  expect(cycleRegion(1, seen)).toBe(false);
  expect(focused()).toBe('confirm');
  $('dialog').removeAttribute('open');
  expect(cycleRegion(1, seen)).toBe(true);
  expect(focused()).toBe('row');
});

it('cycles from inline session details as part of the conversation', () => {
  const $ = screen(
    SESSION.replace(
      '</section>',
      '</section><aside data-focus-region="conversation"><button id="details">Branch</button></aside>',
    ),
  );
  $('#details').focus();
  expect(cycleRegion(1, seen)).toBe(true);
  expect(focused()).toBe('input');
  $('#details').focus();
  expect(cycleRegion(-1, seen)).toBe(true);
  expect(focused()).toBe('row');
});
