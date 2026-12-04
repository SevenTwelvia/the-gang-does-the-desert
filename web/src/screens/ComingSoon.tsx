import { CircleDollarSign, Images, MessageCircle, Trophy } from 'lucide-react';

const TABS = {
  money: {
    title: 'Money',
    icon: CircleDollarSign,
    text: 'Pools for firewood, food and gear, and who owes whom, are on the way.',
  },
  media: {
    title: 'Media',
    icon: Images,
    text: 'Everyone’s photos and videos, by day, are on the way.',
  },
  chat: {
    title: 'Chat',
    icon: MessageCircle,
    text: 'The group chat, with GIFs, voice notes, polls and pins, is on the way.',
  },
  prizes: {
    title: 'Prizes',
    icon: Trophy,
    text: 'The Desert Olympics, voting and the ceremony are on the way.',
  },
} as const;

/** Tabs that later updates fill in. */
export function ComingSoon({ tab }: { tab: keyof typeof TABS }) {
  const { title, icon: Icon, text } = TABS[tab];
  return (
    <div className="page page-top">
      <h1 className="large-title">{title}</h1>
      <div className="card empty">
        <span className="empty-icon">
          <Icon size={30} aria-hidden="true" />
        </span>
        <p className="section-title">Coming soon</p>
        <p className="lede">{text}</p>
      </div>
    </div>
  );
}
