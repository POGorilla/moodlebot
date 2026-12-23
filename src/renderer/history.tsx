import { useMemo, useState } from 'preact/hooks';
import type { HistoryEntry } from '../shared/api.ts';
import { useApp, useTexts } from './context.ts';
import { Empty, Exchange, Icon } from './parts.tsx';

const PAGE = 50;

/** Lets "sir" find "șir", since many people type without Romanian letters. */
const simplify = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

export function History() {
  const { snapshot, entries } = useApp();
  const { ui } = useTexts();
  const { language, keepHistory } = snapshot.settings;
  const [query, setQuery] = useState('');
  const [shown, setShown] = useState(PAGE);

  const matching = useMemo(() => {
    const wanted = simplify(query.trim());
    const newestFirst = entries.toReversed();
    return wanted ? newestFirst.filter((entry) => simplify(`${entry.question}\n${entry.answer}\n${entry.file?.name ?? ''}`).includes(wanted)) : newestFirst;
  }, [entries, query]);

  const dayName = (at: number) => {
    const day = new Date(at).toDateString();
    if (day === new Date().toDateString()) return ui.today;
    if (day === new Date(Date.now() - 86_400_000).toDateString()) return ui.yesterday;
    return new Intl.DateTimeFormat(language === 'ro' ? 'ro' : 'en-GB', { weekday: 'long', day: 'numeric', month: 'long' }).format(at);
  };
  const days = new Map<string, HistoryEntry[]>();
  for (const entry of matching.slice(0, shown)) {
    const name = dayName(entry.at);
    days.set(name, [...(days.get(name) ?? []), entry]);
  }

  return (
    <div
      class="sheet scrolled"
      ref={(sheet) => {
        const page = sheet?.parentElement;
        if (page) page.onscroll = () => page.scrollTop + page.clientHeight > page.scrollHeight - 400 && shown < matching.length && setShown(shown + PAGE);
      }}
    >
      <div class="search">
        <Icon name="search" />
        <input
          type="search"
          value={query}
          placeholder={ui.searchHistory}
          aria-label={ui.searchHistory}
          autofocus
          onInput={(event) => {
            setQuery(event.currentTarget.value);
            setShown(PAGE);
          }}
        />
      </div>
      {!keepHistory && <p class="indented muted">{ui.historyOff}</p>}
      {[...days].map(([name, dayEntries]) => (
        <section key={name}>
          <h2 class="day">{name}</h2>
          {dayEntries.map((entry) => (
            <Exchange key={entry.id} entry={entry} />
          ))}
        </section>
      ))}
      {matching.length === 0 &&
        (query.trim() ? (
          <Empty title={ui.noMatches(query.trim())} action={{ label: ui.clearSearch, run: () => setQuery('') }} />
        ) : (
          <Empty title={ui.noHistory}>{ui.noHistoryText}</Empty>
        ))}
    </div>
  );
}
