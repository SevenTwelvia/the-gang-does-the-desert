// Message text on screen: the pieces parseMessage() finds (shared/src/chat.ts), as React
// elements. Text is only ever text here: nothing from a message becomes HTML.

import { useState, type ReactNode } from 'react';
import { parseMessage, type MentionTarget, type TextPiece } from '@dg/shared/client';

export interface TextContext {
  /** People the server found mentioned in this message (only they are highlighted). */
  people: readonly MentionTarget[];
  /** The group's custom emoji: shortcode → picture. */
  emoji: ReadonlyMap<string, string>;
  /** The viewer, so mentions of them stand out more. */
  meId: string | null;
}

/** "@everyone" and "@Dusty" (when it's you) stand out more than other mentions. */
export function mentionClass(piece: Extract<TextPiece, { t: 'mention' }>, meId: string | null) {
  return piece.everyone || (meId !== null && piece.personId === meId)
    ? 'mention mention-me'
    : 'mention';
}

/** Spoilers stay hidden until tapped, then stay shown. */
function Spoiler({ children }: { children: ReactNode }) {
  const [shown, setShown] = useState(false);
  if (shown) return <span className="spoiler is-shown">{children}</span>;
  return (
    <button
      type="button"
      className="spoiler"
      aria-label="Spoiler. Tap to show it"
      onClick={(e) => {
        // The tap is for the spoiler, not the message (which would open its actions).
        e.stopPropagation();
        setShown(true);
      }}
    >
      <span aria-hidden="true">{children}</span>
    </button>
  );
}

export function renderPieces(pieces: readonly TextPiece[], ctx: TextContext): ReactNode[] {
  return pieces.map((p, i) => {
    switch (p.t) {
      case 'text':
        return p.s;
      case 'bold':
        return <strong key={i}>{renderPieces(p.kids, ctx)}</strong>;
      case 'italic':
        return <em key={i}>{renderPieces(p.kids, ctx)}</em>;
      case 'strike':
        return <s key={i}>{renderPieces(p.kids, ctx)}</s>;
      case 'spoiler':
        return <Spoiler key={i}>{renderPieces(p.kids, ctx)}</Spoiler>;
      case 'link':
        return (
          <a key={i} href={p.href} target="_blank" rel="noopener noreferrer">
            {p.s}
          </a>
        );
      case 'mention':
        return (
          <span key={i} className={mentionClass(p, ctx.meId)}>
            {p.s}
          </span>
        );
      case 'emoji': {
        const url = ctx.emoji.get(p.name);
        return url ? (
          <img
            key={i}
            className="custom-emoji"
            src={url}
            alt={`:${p.name}:`}
            title={`:${p.name}:`}
          />
        ) : (
          `:${p.name}:`
        );
      }
      default:
        return null;
    }
  });
}

/** A message's text with its formatting, links, mentions and custom emoji. */
export function ChatText({ text, ctx }: { text: string; ctx: TextContext }) {
  const pieces = parseMessage(text, ctx.people, new Set(ctx.emoji.keys()));
  return <>{renderPieces(pieces, ctx)}</>;
}

const ONE_EMOJI =
  '\\p{Extended_Pictographic}(?:\\uFE0F|\\p{Emoji_Modifier})*(?:\\u200D\\p{Extended_Pictographic}(?:\\uFE0F|\\p{Emoji_Modifier})*)*';
const EMOJI_ONLY = new RegExp(`^(?:${ONE_EMOJI}\\s*){1,3}$`, 'u');

/** One to three emoji and nothing else show bigger, like on phones' own chat apps. */
export function isEmojiOnly(text: string): boolean {
  return EMOJI_ONLY.test(text.trim());
}
