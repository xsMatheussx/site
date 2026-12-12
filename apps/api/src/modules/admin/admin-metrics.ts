/**
 * Janela das métricas do admin.
 *
 * Fuso: America/Sao_Paulo — o "dia" da série é o dia civil brasileiro,
 * não o dia UTC. Uma venda às 23h30 de São Paulo (02h30 UTC do dia
 * seguinte) conta no dia brasileiro em que ela aconteceu.
 *
 * O período são os últimos `days` dias civis nesse fuso, incluindo
 * hoje: de 00h00 (São Paulo) de `from` até 00h00 de amanhã
 * (exclusivo), que é o fim do dia `to`.
 */
export const ADMIN_METRICS_TIMEZONE = 'America/Sao_Paulo';

export type MetricsPeriod = {
  /** Primeiro dia do período (YYYY-MM-DD, São Paulo). */
  from: string;
  /** Último dia do período, inclusive (YYYY-MM-DD, São Paulo). */
  to: string;
  /** Todos os dias do período, em ordem (YYYY-MM-DD). */
  dates: string[];
  /** Instante UTC do início do período (00h00 SP de `from`). */
  start: Date;
  /** Instante UTC do fim do período, exclusivo (00h00 SP de amanhã). */
  end: Date;
};

type DateParts = { year: number; month: number; day: number };

function partsInTimezone(date: Date): DateParts & { hour: number; minute: number; second: number } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: ADMIN_METRICS_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    hour: get('hour') % 24,
    minute: get('minute'),
    second: get('second'),
  };
}

/** Deslocamento do fuso em relação ao UTC no instante dado (ms). */
function timezoneOffsetMs(date: Date): number {
  const local = partsInTimezone(date);
  const localAsUtc = Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute, local.second);
  return localAsUtc - Math.floor(date.getTime() / 1000) * 1000;
}

/** Instante UTC correspondente a 00h00 em São Paulo do dia dado. */
function midnightInTimezone({ year, month, day }: DateParts): Date {
  const guess = Date.UTC(year, month - 1, day);
  // Uma correção basta na prática; a segunda cobre viradas de horário
  // de verão (hoje inexistentes no Brasil, mas sem custo manter).
  let instant = guess - timezoneOffsetMs(new Date(guess));
  instant = guess - timezoneOffsetMs(new Date(instant));
  return new Date(instant);
}

function addDays({ year, month, day }: DateParts, delta: number): DateParts {
  const shifted = new Date(Date.UTC(year, month - 1, day + delta));
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
  };
}

function dateKey({ year, month, day }: DateParts): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${year}-${pad(month)}-${pad(day)}`;
}

export function metricsPeriod(days: number, now: Date = new Date()): MetricsPeriod {
  const today = partsInTimezone(now);
  const first = addDays(today, -(days - 1));
  const dates = Array.from({ length: days }, (_, index) => dateKey(addDays(first, index)));
  return {
    from: dates[0],
    to: dates[dates.length - 1],
    dates,
    start: midnightInTimezone(first),
    end: midnightInTimezone(addDays(today, 1)),
  };
}
