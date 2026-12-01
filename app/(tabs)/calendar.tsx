import { createElement, useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, Text, View } from 'react-native';
import { router } from 'expo-router';
import { agendaEmbedUrl, GOOGLE_CALENDAR_SETUP_HINT, monthEmbedUrl, resolveGoogleCalendarEmbedUrl } from '../../src/calendarDetect';
import { fetchFamilyCalendar, occurrencesInRange, type FamilyOccurrence, type FamilySeries } from '../../src/familyIcs';
import { getFamilyCalendarLinks } from '../../src/api';
import { familyCalendarLinks, type FamilyCalendarLink } from '../../src/familyCalendars';
import { MonthCalendar } from '../../src/MonthCalendar';
import {
  dayKey,
  dateFromDayKey,
  eventOverlapsLocalDay,
  monthTitle,
  planStartForDate,
  startOfMonth,
  visibleMonthRange,
  type MonthEvent,
} from '../../src/monthGrid';
import { Page, Card, Button, styles, colors, openLink, when } from '../../src/ui';

const resolvedEmbed = resolveGoogleCalendarEmbedUrl(process.env.EXPO_PUBLIC_GOOGLE_CALENDAR_EMBED_URL);
const monthSrc = resolvedEmbed ? monthEmbedUrl(resolvedEmbed) : null;
const agendaSrc = resolvedEmbed ? agendaEmbedUrl(resolvedEmbed) : null;

function FamilyEmbed({ src, label }: { src: string; label: string }) {
  return createElement('iframe', {
    title: label,
    src,
    style: { border: 0, width: '100%', height: 720 },
    referrerPolicy: 'no-referrer-when-downgrade',
  });
}

function toMonthEvents(events: FamilyOccurrence[]): MonthEvent[] {
  return events.map(event => ({
    key: `google:${event.uid}:${event.start}`,
    title: event.title,
    start: event.start,
    end: event.end,
    allDay: event.allDay,
    source: 'google',
    location: event.location,
  }));
}

function whenLabel(event: MonthEvent): string {
  return event.allDay ? 'All day' : when(event.start);
}

export default function MyCalendar() {
  const [view, setView] = useState<'month' | 'agenda'>('month');
  const [month, setMonth] = useState(() => startOfMonth(new Date()));
  const [selected, setSelected] = useState<string | null>(() => dayKey(new Date()));
  const [series, setSeries] = useState<FamilySeries[]>([]);
  const [phase, setPhase] = useState<'loading' | 'ready' | 'embed' | 'error'>(resolvedEmbed ? 'loading' : 'error');
  const [error, setError] = useState(resolvedEmbed ? '' : GOOGLE_CALENDAR_SETUP_HINT);
  const [refreshing, setRefreshing] = useState(false);
  const [links, setLinks] = useState<FamilyCalendarLink[]>(() => familyCalendarLinks());

  const load = useCallback(async (mode: 'initial' | 'refresh') => {
    if (!resolvedEmbed) {
      setPhase('error');
      setError(GOOGLE_CALENDAR_SETUP_HINT);
      setRefreshing(false);
      return;
    }
    if (mode === 'refresh') setRefreshing(true);
    else setPhase(current => (current === 'ready' ? current : 'loading'));
    setLinks(await getFamilyCalendarLinks());
    try {
      const next = await fetchFamilyCalendar(resolvedEmbed);
      setSeries(next);
      setError('');
      setPhase('ready');
    } catch (err) {
      const message = err instanceof Error && err.message
        ? err.message
        : 'The family calendar could not load. Try again in a moment.';
      if (Platform.OS === 'web' && monthSrc) {
        setPhase('embed');
        setError('');
      } else {
        setError(message);
        setPhase('error');
      }
    } finally {
      setRefreshing(false);
    }
  }, []);

  useEffect(() => { void load('initial'); }, [load]);

  const range = useMemo(() => visibleMonthRange(month), [month]);
  const monthEvents = useMemo(
    () => (phase === 'ready' ? toMonthEvents(occurrencesInRange(series, range)) : []),
    [phase, series, range],
  );
  const agendaEvents = useMemo(() => {
    if (phase !== 'ready') return [];
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    const end = new Date(start);
    end.setDate(end.getDate() + 60);
    return toMonthEvents(occurrencesInRange(series, { start, end }));
  }, [phase, series]);
  const selectedDate = selected ? dateFromDayKey(selected) : null;
  const selectedEvents = selectedDate
    ? monthEvents.filter(event => eventOverlapsLocalDay(event.start, event.end, selectedDate))
    : [];
  const embedSource = view === 'month' ? monthSrc : agendaSrc;

  function openPlan(date: Date) {
    setSelected(dayKey(date));
    router.push({ pathname: '/plan', params: { start: planStartForDate(date) } });
  }

  return (
    <Page refreshing={refreshing} onRefresh={() => void load('refresh')}>
      <View style={styles.chrome}>
        <View style={styles.intro}>
          <Text style={styles.eyebrow}>FAMILY CALENDAR</Text>
          <Text style={styles.title}>What's going on with the family?</Text>
          <Text style={styles.lede}>The family Google calendar. Create a plan to add something, or switch Month and Agenda.</Text>
        </View>
        <Button title="+ Create a plan" onPress={() => router.push('/plan')} />
        <View style={styles.row}>
          <Pressable accessibilityRole="button" accessibilityState={{ selected: view === 'month' }} onPress={() => setView('month')} style={[styles.segment, view === 'month' && styles.segmentSelected]}>
            <Text style={[styles.segmentText, view === 'month' && styles.segmentTextSelected]}>Month</Text>
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityState={{ selected: view === 'agenda' }} onPress={() => setView('agenda')} style={[styles.segment, view === 'agenda' && styles.segmentSelected]}>
            <Text style={[styles.segmentText, view === 'agenda' && styles.segmentTextSelected]}>Agenda</Text>
          </Pressable>
          {!!monthSrc && (
            <Pressable accessibilityRole="link" onPress={() => void openLink(monthSrc)} style={styles.segment}>
              <Text style={styles.segmentText}>Open in Google Calendar</Text>
            </Pressable>
          )}
        </View>
      </View>

      {phase === 'loading' && (
        <ActivityIndicator accessibilityLabel="Loading the family calendar" color={colors.harbor} style={{ marginTop: 12 }} />
      )}
      {phase === 'error' && (
        <Card>
          <Text style={styles.heading}>Calendar didn't load</Text>
          <Text style={styles.body}>{error}</Text>
          {!!resolvedEmbed && <Button title="Try again" onPress={() => void load('initial')} />}
        </Card>
      )}

      {phase === 'embed' && embedSource ? (
        <Card>
          <Text style={styles.heading}>{view === 'month' ? 'Family month' : 'Family agenda'}</Text>
          <Text style={styles.lede}>{view === 'month' ? 'Same month look as mikewilley.app — the public family calendar.' : 'Upcoming family Google calendar events.'}</Text>
          <View style={{ height: 720, marginHorizontal: -20, marginBottom: -20, overflow: 'hidden', borderBottomLeftRadius: 20, borderBottomRightRadius: 20, borderTopWidth: 1, borderColor: colors.fog, backgroundColor: colors.surface }}>
            <FamilyEmbed src={embedSource} label={view === 'month' ? 'Google Calendar month' : 'Google Calendar agenda'} />
          </View>
        </Card>
      ) : view === 'month' ? (
        <View style={{ gap: 12 }}>
          <MonthCalendar
            month={month}
            selectedKey={selected}
            events={monthEvents}
            onMonthChange={next => { setMonth(startOfMonth(next)); setSelected(null); }}
            onToday={() => { const now = new Date(); setMonth(startOfMonth(now)); setSelected(dayKey(now)); }}
            onSelectDay={cell => setSelected(cell.key)}
            onCreateDay={cell => openPlan(cell.date)}
            onPressEvent={event => setSelected(dayKey(new Date(event.start)))}
          />
          {phase === 'ready' && monthEvents.length === 0 && (
            <Text style={styles.body}>Nothing on the family calendar in {monthTitle(month)}.</Text>
          )}
          {selectedDate ? (
            <View style={{ gap: 12 }}>
              <Text style={styles.heading}>{selectedDate.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })}</Text>
              {selectedEvents.length ? selectedEvents.map(item => (
                <Card key={item.key}>
                  <Text style={styles.eyebrow}>{whenLabel(item)} · Family</Text>
                  <Text style={styles.heading}>{item.title}</Text>
                  {!!item.location && <Text style={styles.body}>{item.location}</Text>}
                </Card>
              )) : phase === 'ready' ? <Text style={styles.body}>Nothing on the family calendar this day.</Text> : null}
              <Button title="+ Plan for this day" onPress={() => openPlan(selectedDate)} />
            </View>
          ) : (
            <Button title="Show today" onPress={() => { const now = new Date(); setMonth(startOfMonth(now)); setSelected(dayKey(now)); }} />
          )}
        </View>
      ) : (
        <View style={{ gap: 12 }}>
          <Text style={styles.heading}>Coming up</Text>
          {phase === 'ready' && agendaEvents.length === 0 && (
            <Text style={styles.body}>Nothing coming up on the family calendar.</Text>
          )}
          {agendaEvents.map(item => (
            <Card key={item.key}>
              <Text style={styles.eyebrow}>{whenLabel(item)} · {new Date(item.start).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })}</Text>
              <Text style={styles.heading}>{item.title}</Text>
              {!!item.location && <Text style={styles.body}>{item.location}</Text>}
            </Card>
          ))}
        </View>
      )}

      <Card>
        <Text style={styles.heading}>School calendars and holidays</Text>
        <Text style={styles.lede}>Official calendars for the current school year, plus the federal and Virginia holiday lists.</Text>
        {links.map(link => (
          <Pressable key={link.id} accessibilityRole="link" onPress={() => void openLink(link.href)} style={{ paddingVertical: 8 }}>
            <Text style={[styles.heading, { color: colors.harbor }]}>{link.label} ↗</Text>
            <Text style={styles.lede}>{link.detail}</Text>
          </Pressable>
        ))}
      </Card>
    </Page>
  );
}
