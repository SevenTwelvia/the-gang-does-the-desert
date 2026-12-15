import { useId } from 'react';
import { initials, type Person } from '@dg/shared/client';

type AvatarPerson = Pick<Person, 'firstName' | 'lastName' | 'color'> & {
  avatarUrl?: string | null;
};

/** Initials in white on the person's colour (photos come with Media). */
export function Avatar({
  person,
  size = 40,
  online,
}: {
  person: AvatarPerson;
  size?: number;
  online?: boolean;
}) {
  const circle = (
    <span
      className="avatar"
      aria-hidden="true"
      style={{
        width: size,
        height: size,
        background: person.color,
        fontSize: Math.round(size * 0.38),
      }}
    >
      {person.avatarUrl ? (
        <img src={person.avatarUrl} alt="" />
      ) : (
        initials(person.firstName, person.lastName)
      )}
    </span>
  );
  if (!online) return circle;
  return (
    <span className="avatar-presence" aria-hidden="true">
      {circle}
      <span className="presence-dot" />
    </span>
  );
}

/** The app icon: a sun setting behind two dunes. */
export function AppIcon({ size = 64, radius }: { size?: number; radius?: number }) {
  const id = useId();
  const detail = size >= 48;
  return (
    <svg
      className="app-art"
      width={size}
      height={size}
      viewBox="0 0 100 100"
      aria-hidden="true"
      style={{ borderRadius: radius ?? Math.round(size * 0.225) }}
    >
      <defs>
        <linearGradient id={`${id}sky`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#2E3170" />
          <stop offset="0.42" stopColor="#9E5A8C" />
          <stop offset="0.66" stopColor="#F59A62" />
          <stop offset="0.8" stopColor="#FFC27A" />
        </linearGradient>
        <radialGradient id={`${id}glow`} cx="0.5" cy="0.5" r="0.5">
          <stop offset="0" stopColor="#FFE7B8" stopOpacity="0.9" />
          <stop offset="1" stopColor="#FFB46E" stopOpacity="0" />
        </radialGradient>
      </defs>
      <rect width="100" height="100" fill={`url(#${id}sky)`} />
      {detail ? <circle cx="50" cy="60" r="30" fill={`url(#${id}glow)`} /> : null}
      <circle cx="50" cy="60" r="17" fill="#FFF3DA" />
      <path d="M0 63 C 18 55, 32 54, 47 61 S 80 69, 100 57 L 100 100 L 0 100 Z" fill="#D9784C" />
      <path d="M0 79 C 22 67, 40 66, 58 75 S 86 85, 100 75 L 100 100 L 0 100 Z" fill="#9B4523" />
      {detail ? (
        <path
          d="M0 79 C 22 67, 40 66, 58 75"
          fill="none"
          stroke="#FFD39A"
          strokeWidth="1.3"
          strokeLinecap="round"
        />
      ) : null}
    </svg>
  );
}

/** The same scene, wide, behind the Home header until a trip cover replaces it. */
export function CoverArt() {
  const id = useId();
  return (
    <svg
      className="cover-art"
      viewBox="0 0 400 190"
      preserveAspectRatio="xMidYMax slice"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={`${id}sky`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#2E3170" />
          <stop offset="0.45" stopColor="#9E5A8C" />
          <stop offset="0.7" stopColor="#F59A62" />
          <stop offset="0.85" stopColor="#FFC27A" />
        </linearGradient>
        <radialGradient id={`${id}glow`} cx="0.5" cy="0.5" r="0.5">
          <stop offset="0" stopColor="#FFE7B8" stopOpacity="0.9" />
          <stop offset="1" stopColor="#FFB46E" stopOpacity="0" />
        </radialGradient>
      </defs>
      <rect width="400" height="190" fill={`url(#${id}sky)`} />
      <circle cx="200" cy="123" r="62" fill={`url(#${id}glow)`} />
      <circle cx="200" cy="123" r="32" fill="#FFF3DA" />
      <path
        d="M0 128 C 72 115, 128 113, 188 125 S 320 138, 400 118 L 400 190 L 0 190 Z"
        fill="#D9784C"
      />
      <path
        d="M0 155 C 88 135, 160 133, 232 148 S 344 165, 400 148 L 400 190 L 0 190 Z"
        fill="#9B4523"
      />
      <path
        d="M0 155 C 88 135, 160 133, 232 148"
        fill="none"
        stroke="#FFD39A"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </svg>
  );
}
