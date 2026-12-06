// Prizes' organizer tools once voting is open (organizers and admins): move the close time, start
// the ceremony, present it on a TV, reveal everything at once, and the (locked) category list.
// Before voting opens, the list's own tools live on the Categories screen.

import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Clock, Eye, ListOrdered, PartyPopper, Tv, Wrench } from 'lucide-react';
import { TV_CODE_HOURS, type PrizesView } from '@dg/shared/client';
import { errorMessage } from '../../api/client';
import {
  prizeKeys,
  prizesApi,
  prizesChanged,
  viewChanged,
  type TvJoinCode,
} from '../../api/prizes';
import { Sheet } from '../../components/Sheet';
import { Button, FormError, Row, RowButton, RowLink } from '../../components/ui';
import { useNow, useToast } from '../../session';
import { CloseSheet } from './CloseSheet';
import { ConfirmSheet, Fold, withTrip } from './parts';
import { campDay, closeLabel, noCeremony } from './text';

/** Whether the viewer sees the organizer tools on the ballot at all. */
export function hasOrganizerTools(view: PrizesView): boolean {
  return view.can.moveClose || view.can.runCeremony;
}

export function OrganizerTools({ view, asked }: { view: PrizesView; asked?: string }) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const toast = useToast();
  const [sheet, setSheet] = useState<'close' | 'start' | 'tv' | 'reveal' | null>(null);
  const tz = view.trip.timeZone;
  const trip = view.trip.id;
  const liveTo = withTrip('/prizes/live', trip);

  const start = useMutation({
    mutationFn: () => prizesApi.startCeremony(trip),
    onSuccess: () => {
      prizesChanged(client);
      setSheet(null);
      void navigate(liveTo);
    },
  });
  const reveal = useMutation({
    mutationFn: () => prizesApi.revealAll(trip),
    onSuccess: (next) => {
      viewChanged(client, next, asked);
      setSheet(null);
      toast('Every winner is revealed');
    },
  });

  const closed = view.phase === 'closed' || view.phase === 'live';
  const after = 'After voting closes';
  // Closed with no nominee anywhere: there's no ceremony to start or put on a TV. Moving the close
  // time later opens voting again, the only way back.
  const none = noCeremony(view);
  return (
    <Fold
      title="Organizer tools"
      label="Organizer tools"
      icon={<Wrench size={18} aria-hidden="true" />}
      startOpen
      sub={`Organizers and admins · ${view.turnout.voted} of ${view.turnout.going} have voted`}
    >
      <ul className="pz-tools">
        {view.can.moveClose ? (
          <li>
            <RowButton
              icon={<Clock size={18} aria-hidden="true" />}
              title="Move close time"
              sub={`Now ${closeLabel(view.closesAt, tz)}`}
              chevron
              onClick={() => setSheet('close')}
            />
          </li>
        ) : null}
        {none ? (
          <li>
            <Row
              icon={<PartyPopper size={18} aria-hidden="true" />}
              title="No nominees, so no ceremony"
              sub="A later close time opens voting again"
            />
          </li>
        ) : (
          <>
            <li>
              {view.phase === 'live' ? (
                <RowLink
                  to={liveTo}
                  icon={<PartyPopper size={18} aria-hidden="true" />}
                  title="Go to the ceremony"
                  sub="It’s live now"
                />
              ) : (
                <RowButton
                  icon={<PartyPopper size={18} aria-hidden="true" />}
                  title="Start ceremony"
                  sub={closed ? 'Everyone’s phones follow along' : after}
                  chevron={closed}
                  disabled={!view.can.runCeremony}
                  onClick={() => {
                    start.reset();
                    setSheet('start');
                  }}
                />
              )}
            </li>
            <li>
              <RowButton
                icon={<Tv size={18} aria-hidden="true" />}
                title="Present on TV"
                sub={closed ? 'TV or projector' : after}
                chevron={closed}
                disabled={!view.can.runCeremony}
                onClick={() => setSheet('tv')}
              />
            </li>
          </>
        )}
        {view.can.runCeremony ? (
          <li>
            <RowButton
              icon={<Eye size={18} aria-hidden="true" />}
              title="Reveal all results"
              sub="Skip the ceremony"
              chevron
              onClick={() => {
                reveal.reset();
                setSheet('reveal');
              }}
            />
          </li>
        ) : null}
        <li>
          <RowLink
            to={withTrip('/prizes/categories', trip)}
            icon={<ListOrdered size={18} aria-hidden="true" />}
            title="Category list"
            sub={`Locked ${campDay(view.opensAt, tz)}`}
          />
        </li>
      </ul>
      {view.can.moveClose ? (
        <CloseSheet
          view={view}
          asked={asked}
          open={sheet === 'close'}
          onClose={() => setSheet(null)}
        />
      ) : null}
      <ConfirmSheet
        open={sheet === 'start'}
        onClose={() => setSheet(null)}
        title="Start the ceremony?"
        action="Start ceremony"
        busy={start.isPending}
        error={start.error ? errorMessage(start.error) : null}
        onConfirm={() => start.mutate()}
      >
        <p>
          You’ll host it: everyone gets an alert, and their phones follow along as you reveal each
          award. The close time can’t move after this.
        </p>
      </ConfirmSheet>
      <ConfirmSheet
        open={sheet === 'reveal'}
        onClose={() => setSheet(null)}
        title="Reveal all results?"
        action="Reveal every winner"
        busy={reveal.isPending}
        error={reveal.error ? errorMessage(reveal.error) : null}
        onConfirm={() => reveal.mutate()}
      >
        <p>Skip the ceremony and show every winner now? Every ballot is revealed too.</p>
      </ConfirmSheet>
      <TvSheet tripId={trip} open={sheet === 'tv'} onClose={() => setSheet(null)} />
    </Fold>
  );
}

/** "Present on TV": a short code the TV types at /tv, and presenter mode on this screen. */
export function TvSheet({
  tripId,
  open,
  onClose,
}: {
  tripId: string;
  open: boolean;
  onClose: () => void;
}) {
  return (
    <Sheet open={open} onClose={onClose} title="Present on TV" closeLabel="Done">
      <TvCode tripId={tripId} />
    </Sheet>
  );
}

function TvCode({ tripId }: { tripId: string }) {
  const toast = useToast();
  const now = useNow();
  const client = useQueryClient();
  // The sheet forgets everything when it closes: the code lives in the cache, so the host can
  // close it, walk to the TV and open it again (each new code counts toward the hourly limit).
  const saved = useQuery({
    queryKey: prizeKeys.tvCode(tripId),
    queryFn: (): TvJoinCode | null => null,
    enabled: false,
    staleTime: Infinity,
    gcTime: Infinity,
  }).data;
  const shown = saved && saved.expiresAt > now ? saved : null;
  const code = useMutation({
    mutationFn: () => prizesApi.tvCode(tripId),
    onSuccess: (r) => client.setQueryData(prizeKeys.tvCode(tripId), r),
  });
  const stop = useMutation({
    mutationFn: () => prizesApi.stopTv(tripId),
    onSuccess: () => {
      code.reset();
      client.setQueryData(prizeKeys.tvCode(tripId), null);
      toast('TVs stopped showing the ceremony');
    },
  });
  const origin = window.location.host;
  return (
    <div className="stack">
      <p className="callout">
        On the TV (or anything with a browser), open <strong>{origin}/tv</strong> and type the code.
        It shows the ceremony full screen, without your controls, for {TV_CODE_HOURS} hours.
      </p>
      {shown ? (
        <p className="pz-tv-code" aria-label={`Code: ${shown.code.split('').join(' ')}`}>
          {shown.code}
        </p>
      ) : (
        <Button busy={code.isPending} onClick={() => code.mutate()}>
          Get a TV code
        </Button>
      )}
      <FormError
        message={
          code.error ? errorMessage(code.error) : stop.error ? errorMessage(stop.error) : null
        }
      />
      <Button variant="secondary" busy={stop.isPending} onClick={() => stop.mutate()}>
        Stop showing on TVs
      </Button>
      <RowLink
        to={withTrip('/prizes/present', tripId)}
        icon={<Tv size={18} aria-hidden="true" />}
        title="Presenter mode on this screen"
        sub="Full screen; you drive it with the arrow keys"
      />
    </div>
  );
}
