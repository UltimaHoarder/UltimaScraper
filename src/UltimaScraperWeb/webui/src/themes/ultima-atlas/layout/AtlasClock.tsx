import { useEffect, useState } from 'react';
import { useI18n } from '../../../i18n/i18n';

/** Live 24-hour local clock for the shell header. */
export function AtlasClock() {
  const { locale } = useI18n();
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  return (
    <time className="atlas-shell-clock" dateTime={new Date(now).toISOString()}>
      {new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).format(now)}
    </time>
  );
}
