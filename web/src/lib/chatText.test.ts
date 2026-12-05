import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { parseMessage } from '@dg/shared/client';
import { ChatText, isEmojiOnly, renderPieces, type TextContext } from './chatText';

const ctx: TextContext = {
  people: [
    { id: 'p-dusty', nickname: 'Dusty' },
    { id: 'p-chef', nickname: 'Chef' },
  ],
  emoji: new Map([['tumbleweed', '/api/files/e1']]),
  meId: 'p-dusty',
};

// React adds a preload hint for pictures when rendering on its own; the chat doesn't need it.
const html = (text: string) =>
  renderToStaticMarkup(createElement(ChatText, { text, ctx })).replace(/<link [^>]*>/g, '');

describe('message text', () => {
  it('formats bold, italic, strike and nested marks', () => {
    expect(html('*NOW* _please_ ~maybe~')).toBe(
      '<strong>NOW</strong> <em>please</em> <s>maybe</s>',
    );
    expect(html('*bold _and italic_*')).toBe('<strong>bold <em>and italic</em></strong>');
  });

  it('never turns message text into HTML', () => {
    expect(html('<img src=x onerror=alert(1)> & "quotes"')).toBe(
      '&lt;img src=x onerror=alert(1)&gt; &amp; &quot;quotes&quot;',
    );
  });

  it('links open in a new tab without handing over the page', () => {
    expect(html('Stake down. alerts.weather.gov')).toBe(
      'Stake down. <a href="https://alerts.weather.gov" target="_blank" rel="noopener noreferrer">alerts.weather.gov</a>',
    );
  });

  it('highlights mentions, more so for the viewer and @everyone', () => {
    expect(html('@Dusty and @Chef, @everyone')).toBe(
      '<span class="mention mention-me">@Dusty</span> and <span class="mention">@Chef</span>, <span class="mention mention-me">@everyone</span>',
    );
  });

  it('shows custom emoji as pictures and unknown shortcodes as text', () => {
    expect(html('look :tumbleweed: :nope:')).toBe(
      'look <img class="custom-emoji" src="/api/files/e1" alt=":tumbleweed:" title=":tumbleweed:"/> :nope:',
    );
    const pieces = renderPieces([{ t: 'emoji', name: 'gone' }], ctx);
    expect(pieces).toEqual([':gone:']);
  });

  it('hides spoilers behind a button until tapped', () => {
    const out = html('the winner is ||Smokey||');
    expect(out).toBe(
      'the winner is <button type="button" class="spoiler" aria-label="Spoiler. Tap to show it"><span aria-hidden="true">Smokey</span></button>',
    );
    expect(parseMessage('||a||')[0]).toMatchObject({ t: 'spoiler' });
  });

  it('spots messages that are only a few emoji', () => {
    expect(isEmojiOnly('🔥')).toBe(true);
    expect(isEmojiOnly('🌮 🔥 👍🏽')).toBe(true);
    expect(isEmojiOnly('❤️')).toBe(true);
    expect(isEmojiOnly('Tacos 🌮')).toBe(false);
    expect(isEmojiOnly('🔥🔥🔥🔥')).toBe(false);
    expect(isEmojiOnly('')).toBe(false);
  });
});
