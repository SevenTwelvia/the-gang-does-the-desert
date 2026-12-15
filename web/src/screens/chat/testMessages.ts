// Sample messages for the chat's unit tests.

import type { ChatMessage, PersonLite } from '@dg/shared/client';

export const person = (id: string, nickname: string): PersonLite => ({
  id,
  nickname,
  firstName: nickname,
  lastName: 'Test',
  color: '#7C2D12',
  avatarUrl: null,
  kind: 'member',
});

export const DUSTY = person('p-dusty', 'Dusty');
export const MIKE = person('p-mike', 'Big Mike');
export const SANDY = person('p-sandy', 'Sandy');

export function msg(over: Partial<ChatMessage> & { id: string }): ChatMessage {
  const writtenAt = over.writtenAt ?? 1_000_000;
  return {
    seq: 1,
    clientId: null,
    author: MIKE,
    kind: 'text',
    text: 'hello',
    writtenAt,
    createdAt: writtenAt,
    late: false,
    editedAt: null,
    deleted: null,
    replyTo: null,
    threadId: null,
    alsoInChat: false,
    thread: null,
    mentions: { everyone: false, people: [] },
    mentionsMe: false,
    reactions: [],
    attachments: [],
    voice: null,
    media: null,
    gif: null,
    sticker: null,
    poll: null,
    location: null,
    preview: null,
    system: null,
    pinned: null,
    title: null,
    bookmarked: false,
    bookmarkTitle: null,
    seenCount: null,
    canEdit: false,
    canUnsend: false,
    canRemove: false,
    canRestore: false,
    ...over,
  };
}
